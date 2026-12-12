"""The ideas box: players write what they would like added to the game, and the owner (or Claude, when asked)
reads them later.

  POST /api/ideas   {"text": "...", "name": "...", "version": "8.1.17"}   (sent as text/plain, so no CORS preflight)
  GET  /api/ideas   {"ideas": [{"id", "t", "name", "text", "v"}, ...newest first], "github": true|false}

Ideas are kept in DATA_DIR/ideas.json. Free Render instances have no lasting disk (the file is gone after a restart),
so when the environment variable GITHUB_TOKEN is set each idea is ALSO opened as an issue labelled "idea" in
GITHUB_REPO (default artogrulx/turbo-engine), where it stays for good. The token needs only the "Issues: read and
write" permission on that one repository. Only the standard library is used.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.request

MAX_TEXT = 600
MAX_NAME = 16
MAX_KEPT = 500                    # the oldest ideas are dropped beyond this
RATE = (5, 600)                   # at most 5 ideas per 10 minutes from one address
_CTRL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')


def clean(text, limit):
    if not isinstance(text, str):
        return ''
    text = _CTRL.sub('', text).replace('\r\n', '\n').replace('\r', '\n')
    text = re.sub(r'\n{3,}', '\n\n', text).strip()
    return text[:limit]


class Ideas:
    def __init__(self, path=None, token=None, repo=None, post=None):
        self.path = path
        self.token = (token or '').strip()
        self.repo = (repo or 'artogrulx/turbo-engine').strip()
        self.post = post or self._post_github         # replaced in tests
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
        if self.token:
            threading.Thread(target=self._safe_post, args=(idea,), daemon=True).start()
        return 200, 'Thank you! Your idea was sent.', idea

    def listing(self):
        with self.lock:
            return {'ideas': list(reversed(self.items)), 'github': bool(self.token)}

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
