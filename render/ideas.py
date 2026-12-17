"""The ideas box: players write what they would like added to the game, and the owner (or Claude, when asked)
reads them later.

  POST /api/ideas   {"text": "...", "name": "...", "version": "8.1.17"}   (sent as text/plain, so no CORS preflight)
  GET  /api/ideas   {"ideas": [{"id", "t", "name", "text", "v"}, ...newest first], "github": true|false}

Ideas are kept in DATA_DIR/ideas.json. Free Render instances have no lasting disk (the file is gone after a restart),
so each idea is also passed on to the owner's messaging server (the "archive": IDEAS_ARCHIVE, on by default on Render
only), which keeps it in a database; GET /api/ideas shows that list together with anything not passed on yet. The
archive may be asleep too, so sending retries for a while. No key is involved: ideas are public.

Optionally, when the environment variable GITHUB_TOKEN is set each idea is ALSO opened as an issue labelled "idea" in
GITHUB_REPO (default artogrulx/turbo-engine), where it stays for good. The token needs only the "Issues: read and
write" permission on that one repository. Only the standard library is used.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.request

MAX_TEXT = 600
MAX_NAME = 16
MAX_KEPT = 500                    # the oldest ideas are dropped beyond this
ARCHIVE = 'https://messaging-app-cby7.onrender.com'
RETRY = (0, 15, 45, 120, 240)     # seconds to wait before each try at passing an idea on
CACHE = 15                        # seconds the archive's list is reused
RATE = (5, 600)                   # at most 5 ideas per 10 minutes from one address
_CTRL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')


def clean(text, limit):
    if not isinstance(text, str):
        return ''
    text = _CTRL.sub('', text).replace('\r\n', '\n').replace('\r', '\n')
    text = re.sub(r'\n{3,}', '\n\n', text).strip()
    return text[:limit]


class Ideas:
    def __init__(self, path=None, token=None, repo=None, post=None, archive=''):
        self.path = path
        self.token = (token or '').strip()
        self.repo = (repo or 'artogrulx/turbo-engine').strip()
        self.post = post or self._post_github         # replaced in tests
        self.archive = (archive or '').strip().rstrip('/')
        self.queue = []                                # ideas not passed on to the archive yet
        self.sending = False
        self.cached = (0.0, None)                      # (when, the archive's list or None)
        self.fetch_lock = threading.Lock()
        self.items = []
        self.next_id = 1
        self.recent = {}                               # address -> [times]
        self.lock = threading.Lock()
        self.load()

    # ------------------------------------------------------------ storage
    def load(self):
        if not self.path or not os.path.exists(self.path):
            return
        try:
            with open(self.path, encoding='utf-8') as f:
                data = json.load(f)
            items = [i for i in data.get('ideas', []) if isinstance(i, dict) and isinstance(i.get('text'), str)]
            self.items = items[-MAX_KEPT:]
            self.next_id = max([int(i.get('id', 0)) for i in self.items] + [0]) + 1
            if self.archive and self.items:            # a restart before they were passed on: the archive skips repeats
                self.queue = list(self.items)
                self._start_sending()
        except (OSError, ValueError, TypeError) as e:
            print('[ideas] ignoring unreadable ideas file: %s' % e, flush=True)

    def save(self):
        if not self.path:
            return
        try:
            os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
            tmp = self.path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump({'version': 1, 'ideas': self.items}, f, ensure_ascii=False)
            os.replace(tmp, self.path)
        except OSError as e:
            print('[ideas] could not save: %s' % e, flush=True)

    # ------------------------------------------------------------ the box
    def add(self, payload, address='?', now=None):
        """Stores one idea. Returns (status, message, idea_or_None)."""
        now = time.time() if now is None else now
        if not isinstance(payload, dict):
            return 400, 'Send {"text": "..."}', None
        text = clean(payload.get('text'), MAX_TEXT)
        if len(text) < 3:
            return 400, 'Write a few words first', None
        name = clean(payload.get('name'), MAX_NAME).replace('\n', ' ') or 'Someone'
        version = clean(payload.get('version'), 20).replace('\n', ' ')
        with self.lock:
            times = [t for t in self.recent.get(address, []) if now - t < RATE[1]]
            if len(times) >= RATE[0]:
                return 429, 'That is a lot of ideas at once - try again in a few minutes', None
            times.append(now)
            self.recent[address] = times
            if len(self.recent) > 2000:
                self.recent = {a: ts for a, ts in self.recent.items() if ts and now - ts[-1] < RATE[1]}
            idea = {'id': self.next_id, 't': int(now), 'name': name, 'text': text, 'v': version}
            self.next_id += 1
            self.items.append(idea)
            del self.items[:-MAX_KEPT]
            self.save()
            if self.archive:
                self.queue.append(idea)
                self._start_sending()
        if self.token:
            threading.Thread(target=self._safe_post, args=(idea,), daemon=True).start()
        return 200, 'Thank you! Your idea was sent.', idea

    def listing(self):
        """Every idea, newest first. May wait for a sleeping archive, so the server calls it off the event loop."""
        kept = self._archived() if self.archive else None
        with self.lock:
            mine = list(reversed(self.items))
        if kept is not None:
            have = {(i['name'], i['text']) for i in kept}
            mine = [i for i in mine if (i['name'], i['text']) not in have] + kept
            mine.sort(key=lambda i: -i['t'])
        # archive: 'ok' = the lasting list is included, 'offline' = it could not be reached just now, 'off' = none is used
        return {'ideas': mine, 'github': bool(self.token), 'archive': 'off' if not self.archive else 'offline' if kept is None else 'ok'}

    # ------------------------------------------------------------ the archive (the messaging server's database)
    def _call(self, route, data, timeout):
        req = urllib.request.Request(self.archive + route, data=json.dumps(data).encode('utf-8'),
                                     headers={'Content-Type': 'application/json', 'User-Agent': 'open-meadow-server'}, method='POST')
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read(2000000).decode('utf-8'))

    def _archived(self):
        with self.fetch_lock:                          # one request at a time, however many people ask
            when, ideas = self.cached
            if when and time.monotonic() - when < CACHE:
                return ideas
            try:
                out = self._call('/api/game_ideas', {}, 70)
                ideas = [{'id': int(i['id']), 't': int(i['t']), 'name': str(i['name']), 'text': str(i['text']), 'v': str(i.get('v', ''))} for i in out['ideas']]
            except Exception as e:
                print('[ideas] could not read the archive: %r' % e, flush=True)
                ideas = None
            self.cached = (time.monotonic(), ideas)
            return ideas

    def _start_sending(self):                          # called with the lock held (or from __init__)
        if not self.sending:
            self.sending = True
            threading.Thread(target=self._send_all, daemon=True).start()

    def _send_all(self):
        while True:
            with self.lock:
                if not self.queue:
                    self.sending = False
                    return
                idea = self.queue[0]
            for wait in RETRY:
                time.sleep(wait)
                try:
                    self._call('/api/game_idea', {'text': idea['text'], 'name': idea['name'], 'version': idea.get('v', '')}, 70)
                    self.cached = (0.0, None)
                    break
                except urllib.error.HTTPError as e:
                    if e.code in (400, 413):           # it will never be taken; trying again would hold up the others
                        print('[ideas] the archive refused idea %s: %s' % (idea['id'], e.code), flush=True)
                        break
                    err = e
                except Exception as e:
                    err = e
                print('[ideas] archive not reached yet: %r' % err, flush=True)
            else:
                print('[ideas] gave up passing on idea %s' % idea['id'], flush=True)
            with self.lock:
                self.queue.pop(0)

    # ------------------------------------------------------------ GitHub
    def _safe_post(self, idea):
        try:
            self.post(idea)
        except Exception as e:      # never let GitHub trouble reach the game
            print('[ideas] could not open a GitHub issue: %r' % e, flush=True)

    def _post_github(self, idea):
        first = idea['text'].split('\n', 1)[0]
        title = 'Idea: ' + (first[:70] + ('...' if len(first) > 70 else ''))
        body = '%s\n\n---\nFrom **%s** in the game%s (ideas box #%d).' % (
            idea['text'], idea['name'], (' v' + idea['v']) if idea['v'] else '', idea['id'])
        req = urllib.request.Request(
            'https://api.github.com/repos/%s/issues' % self.repo,
            data=json.dumps({'title': title, 'body': body, 'labels': ['idea']}).encode('utf-8'),
            headers={'Authorization': 'Bearer ' + self.token, 'Accept': 'application/vnd.github+json',
                     'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'open-meadow-server', 'Content-Type': 'application/json'},
            method='POST')
        with urllib.request.urlopen(req, timeout=20) as r:
            r.read()
