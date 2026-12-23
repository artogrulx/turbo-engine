/* Open Meadow — desktop/preload.js
 * The small, safe bridge between the Windows app and the game page: window.OM_DESKTOP. The game uses it to know it runs
 * as the app (engine/updater.js, main.js) and to hear about and start updates. Nothing else of the computer is exposed. */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const info = ipcRenderer.sendSync('om:info');
contextBridge.exposeInMainWorld('OM_DESKTOP', {
  version: info.version,
  platform: info.platform,
  /** cb({ state: 'downloading' | 'ready', version?, percent? }) */
  onUpdate(cb) {
    ipcRenderer.on('om:update', (_e, msg) => { try { cb(msg); } catch (err) { /* the game's problem, not the app's */ } });
    ipcRenderer.send('om:ready');                  // an update that finished before the game was listening
  },
  installUpdate() { ipcRenderer.send('om:install'); },
  fullscreen(on) { ipcRenderer.send('om:fullscreen', on); }
});
