#!/usr/bin/env node
/* Open Meadow — desktop/build.js
 * Builds the Windows app and its installer:  node desktop/build.js
 *
 *   1. the single-file game (render/packager.py, the FOREVER copy with the server built in) becomes the app's page
 *   2. a staging folder gets the app (desktop/main.js, preload.js, the icon) and a package.json with the game's version
 *   3. npm installs Electron, electron-builder, electron-updater and resedit there
 *   4. electron-builder makes the Windows (x64) app and an NSIS installer:
 *        dist/Open-Meadow-Setup-<version>.exe   the installer (asks where to install, Start menu + desktop shortcuts)
 *        dist/Open-Meadow-Setup-<version>.exe.blockmap, dist/latest.yml   what the app's updater reads from a release
 *      The .exe's icon and version details are written with resedit (plain JavaScript), and the uninstaller is read out
 *      with electron-builder's own JavaScript reader, so no Wine is needed on Linux.
 *
 * Folders: OM_DESKTOP_WORK (default desktop/.work) holds the staging folder, node_modules, the download caches and dist/.
 * It needs about 1.5 GB. OM_DESKTOP_LINUX=1 also builds an unpacked Linux copy (dist/linux-unpacked) for testing here.
 * To publish: attach the three dist/ files above to the GitHub release named v<version>; installed apps pick it up. */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, 'art');
const WORK = path.resolve(process.env.OM_DESKTOP_WORK || path.join(__dirname, '.work'));
const STAGE = path.join(WORK, 'stage');
const DIST = path.join(WORK, 'dist');
const SERVER = 'https://open-meadow.onrender.com';
const VERSIONS = { electron: '^45.8.2', 'electron-builder': '^26.18.0', 'electron-updater': '^6.8.11', resedit: '^3.1.1' };

function log(...a) { console.log('[desktop]', ...a); }
function version() {
  const m = /OM\.VERSION = '([0-9.]+)'/.exec(fs.readFileSync(path.join(ROOT, 'engine/version.js'), 'utf8'));
  if (!m) throw new Error('no OM.VERSION in engine/version.js');
  return m[1];
}

/** The single-file game, with the server and the FOREVER name built in (the same as every published copy). */
function buildGamePage(out) {
  const py = `
import re, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'render'))})
import packager as pk
h = pk.build_standalone(${JSON.stringify(ROOT)}, ${JSON.stringify(SERVER)})
h, n = re.subn(r'window\\.OPEN_MEADOW_CONFIG = \\{[^}]*\\};', lambda m: 'window.OPEN_MEADOW_CONFIG = { "server": "${SERVER}", "name": "FOREVER" };', h)
assert n == 1, 'config line not found'
open(sys.argv[1], 'w', encoding='utf-8').write(h)
`;
  execFileSync('python3', ['-c', py, out], { stdio: 'inherit' });
}

function stage(v) {
  fs.mkdirSync(path.join(STAGE, 'game'), { recursive: true });
  for (const f of fs.readdirSync(path.join(STAGE, 'game'))) fs.rmSync(path.join(STAGE, 'game', f), { recursive: true, force: true });
  buildGamePage(path.join(STAGE, 'game', 'index.html'));
  const page = fs.readFileSync(path.join(STAGE, 'game', 'index.html'), 'utf8');
  if (!page.includes(`OM.VERSION = '${v}'`)) throw new Error('the game page is not version ' + v);
  fs.copyFileSync(path.join(__dirname, 'main.js'), path.join(STAGE, 'main.js'));
  fs.copyFileSync(path.join(__dirname, 'preload.js'), path.join(STAGE, 'preload.js'));
  fs.copyFileSync(path.join(ART, 'icon.png'), path.join(STAGE, 'icon.png'));
  const pkg = {
    name: 'open-meadow', productName: 'Open Meadow', version: v, description: 'Open Meadow — an original voxel world to explore',
    author: 'ARTOGRUL', license: 'UNLICENSED', private: true, main: 'main.js',
    dependencies: { 'electron-updater': VERSIONS['electron-updater'] },
    devDependencies: { electron: VERSIONS.electron, 'electron-builder': VERSIONS['electron-builder'], resedit: VERSIONS.resedit }
  };
  fs.writeFileSync(path.join(STAGE, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
}

function install() {
  const env = Object.assign({}, process.env, cacheEnv());
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: STAGE, stdio: 'inherit', env });
}
function cacheEnv() {
  return {
    npm_config_cache: path.join(WORK, 'cache', 'npm'),
    ELECTRON_CACHE: path.join(WORK, 'cache', 'electron'),
    ELECTRON_BUILDER_CACHE: path.join(WORK, 'cache', 'electron-builder')
  };
}

/** Sets the Windows .exe's icon and its "Details" (name, version, publisher) without Wine. */
async function editExe(exe, v) {
  const ResEdit = await import(require('url').pathToFileURL(path.join(STAGE, 'node_modules', 'resedit', 'dist', 'index.js')).href);   // an ES module
  const data = fs.readFileSync(exe);
  const pe = ResEdit.NtExecutable.from(data, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(ART, 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length ? groups[0].id : 1, lang = groups.length ? groups[0].lang : 1033;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const [a, b, c] = v.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033); vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: 'Open Meadow', ProductName: 'Open Meadow', CompanyName: 'ARTOGRUL', InternalName: 'Open Meadow',
    OriginalFilename: 'Open Meadow.exe', LegalCopyright: '© ARTOGRUL', FileVersion: v, ProductVersion: v
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  fs.writeFileSync(exe, Buffer.from(pe.generate()));
}

async function build(v) {
  Object.assign(process.env, cacheEnv());
  const builder = require(path.join(STAGE, 'node_modules', 'electron-builder'));
  // The NSIS uninstaller is normally pulled out of a test installer by running it under Wine. electron-builder also has a
  // plain JavaScript reader for that (UninstallerReader, used on macOS); point it there so Linux needs no Wine.
  if (process.platform !== 'win32') require(path.join(STAGE, 'node_modules', 'app-builder-lib', 'out', 'util', 'macosVersion')).isMacOsCatalina = () => true;
  const config = {
    appId: 'io.github.artogrulx.openmeadow',
    productName: 'Open Meadow',
    copyright: '© ARTOGRUL',
    directories: { output: DIST, buildResources: ART },
    files: ['main.js', 'preload.js', 'icon.png', 'game/**/*', 'package.json'],
    asar: true,
    compression: 'normal',
    publish: [{ provider: 'github', owner: 'artogrulx', repo: 'turbo-engine', releaseType: 'release' }],
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      icon: path.join(ART, 'icon.ico'),
      signAndEditExecutable: false,            // no code-signing certificate; the icon and details are set in afterPack
      artifactName: 'Open-Meadow-Setup-${version}.${ext}'
    },
    nsis: {
      oneClick: false,                         // the full installer: welcome, licence, choose folder, install, finish
      perMachine: false,                       // installs for this user: no administrator prompt, quiet updates
      allowElevation: true,
      allowToChangeInstallationDirectory: true,
      installerIcon: path.join(ART, 'icon.ico'),
      uninstallerIcon: path.join(ART, 'icon.ico'),
      installerHeaderIcon: path.join(ART, 'icon.ico'),
      installerSidebar: path.join(ART, 'installer-sidebar.bmp'),
      uninstallerSidebar: path.join(ART, 'installer-sidebar.bmp'),
      installerHeader: path.join(ART, 'installer-header.bmp'),
      license: path.join(ART, 'license.txt'),
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'Open Meadow',
      uninstallDisplayName: 'Open Meadow',
      runAfterFinish: true,
      deleteAppDataOnUninstall: false          // worlds and settings stay
    },
    linux: { target: ['dir'], icon: path.join(ART, 'icon.png'), category: 'Game' },
    afterPack: async (ctx) => {
      if (ctx.electronPlatformName !== 'win32') return;
      const exe = path.join(ctx.appOutDir, 'Open Meadow.exe');
      await editExe(exe, v);
      log('icon and details written to', path.basename(exe));
    }
  };
  const targets = builder.Platform.WINDOWS.createTarget(['nsis'], builder.Arch.x64);
  if (process.env.OM_DESKTOP_LINUX === '1') for (const [k, val] of builder.Platform.LINUX.createTarget(['dir'], builder.Arch.x64)) targets.set(k, val);
  const out = await builder.build({ projectDir: STAGE, targets, config, publish: 'never' });
  return out;
}

(async () => {
  const v = version();
  log('Open Meadow', v, '→', DIST);
  fs.mkdirSync(WORK, { recursive: true });
  stage(v);
  log('installing Electron and the build tools (first time: a few minutes)');
  install();
  const out = await build(v);
  log('done:'); for (const f of out) log('  ' + f);
})().catch((e) => { console.error('[desktop] FAILED', e && e.stack || e); process.exit(1); });
