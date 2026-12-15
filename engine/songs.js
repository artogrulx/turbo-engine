/* Open Meadow — engine/songs.js
 * Songs that come with the game. They show at the top of the music player (♪ Music) next to the player's own songs,
 * cannot be removed, and need no storage. `src` is a path next to index.html; the one-file builds
 * (render/packager.py) put the audio itself inside the page, so they work offline too. */
(function () {
  'use strict';
  window.OM.BUILTIN_SONGS = [
    { id: 'builtin-67-merry-rizzmas', name: '67 Merry Rizzmas', artist: 'ARTOGRUL', src: 'music/67-merry-rizzmas.mp3', duration: 79.5, type: 'audio/mpeg' }
  ];
})();
