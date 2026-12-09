// Helpers shared by the shell page and the game pages. Classic script: sets window.GameKit.
//
// Game page contract. The shell (games/shell/shell.js) loads every game in an iframe. The shell's
// local room (games/shared/localroom.js) matches the answers and keeps every game's state; a game
// page only shows that state. The shell talks to the page through window.gameView, and the page
// talks back through host.send. A game page must provide:
//
//   window.gameView = { key, ready, load, apply, setActive, setStatus }
//
//   - Set window.gameView synchronously while the page script runs, not after the data has
//     loaded: the shell looks for it as soon as the frame fires its load event. A page that
//     reloads itself creates a new gameView, and the shell picks that one up.
//   - key: the game's key, equal to its entry in games/shell/games.json (also the key the
//     bot uses, for example 'universities').
//   - ready: a Promise. Resolve it once the page can draw a snapshot (its own files are
//     loaded); reject it if loading failed. The shell also loads <path>rules.js and
//     <path>answers.json for the room. Until the page and the room's data are both ready, the
//     shell answers Discord guesses with "game is loading", and after a failure of either with
//     "game failed to load".
//   - load(snapshot, host): called once when ready and the room's data are in, and again
//     after the page reloads itself (in a public room also for every new full snapshot after a
//     resync or reconnect). Clear the screen and draw the snapshot, without animations. host is
//     null for a viewer of a public room: show no controls and send nothing. Otherwise
//     host.send(command) returns a Promise: it resolves to the command's result
//     (only { action: 'guess', text } has one: { game, status, gained, message, found,
//     total }) and rejects for an unknown action. Commands: guess, start, finish, reveal,
//     restart, hint (with item).
//   - apply(event): called for each later event of this game, in order. Never call
//     host.send from inside apply: the room is still emitting the event.
//   - setActive(active): the shell calls it with true when this game is on screen and false
//     when another one is, and again after the game's frame loads. The answer input can take
//     focus when it becomes true. The room pauses and runs the clock itself.
//   - setStatus(text, kind): the Discord connection state to show; kind is '', 'on' or 'off'.
//     The shell calls it when the game is shown, when its frame loads and whenever the bridge
//     connection state changes, so expect repeated calls with the same text.
//
// Snapshot (the argument of load) and RoomEvent (the argument of apply) are built by
// games/shared/localroom.js; see its snapshot() and emit() for the fields. A page opened
// outside the shell runs its own room with runStandalone (games/shared/standalone.js).
// Answer normalization is games/shared/norm.js, which rules.js files import.
(() => {
  'use strict';

  const RECONNECT_MS = 2000;
  // Close code the bridge uses when a newer tab takes over the connection.
  const TAKEN_OVER = 4000;
  const DEFAULT_PORT = '8765';

  /**
   * Connect to the Discord bridge at ws://<page host>:<?ws= or 8765>.
   *
   * getGame() names the game shown now; it is sent in every hello.
   * onGuess(text, author) returns the result fields for one guess.
   * onCheck(text), optional, says whether text is an answer without guessing it. When it is
   * given, every hello tells the bot that this page answers checks.
   * onStatus(text, kind) receives the connection state; kind is '', 'on' or 'off'.
   * Call hello() after switching games so the bot learns the new game key.
   */
  function connectBridge({ getGame, onGuess, onCheck, onStatus }) {
    const port = new URLSearchParams(location.search).get('ws') || DEFAULT_PORT;
    const url = `ws://${location.hostname || '127.0.0.1'}:${port}`;
    let socket = null;
    let takenOver = false;

    function status(text, kind) {
      try {
        onStatus(text, kind);
      } catch (err) {
        console.error('[bridge] status handler failed', err);
      }
    }

    function hello() {
      if (socket && socket.readyState === WebSocket.OPEN) {
        // checks: this page answers 'check' messages, so the bot may ask before joining words.
        socket.send(JSON.stringify({ type: 'hello', game: getGame(), checks: typeof onCheck === 'function' }));
      }
    }

    function answer(ws, msg) {
      let res;
      try {
        res = onGuess(msg.text, msg.author || 'Discord');
      } catch (err) {
        console.error('[bridge] guess failed', err);
        res = { error: String(err) };
      }
      ws.send(JSON.stringify({ ...res, type: 'result', id: msg.id }));
    }

    function check(ws, msg) {
      let known = false;
      try {
        known = typeof onCheck === 'function' && onCheck(msg.text) === true;
      } catch (err) {
        console.error('[bridge] check failed', err);
      }
      ws.send(JSON.stringify({ type: 'checked', id: msg.id, known }));
    }

    function connect() {
      const ws = new WebSocket(url);
      socket = ws;
      status('連線中', '');
      ws.addEventListener('open', () => {
        status('已連線', 'on');
        hello();
      });
      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch (err) {
          console.error('[bridge] bad message', event.data, err);
          return;
        }
        if (msg && msg.type === 'guess') answer(ws, msg);
        else if (msg && msg.type === 'check') check(ws, msg);
      });
      ws.addEventListener('close', (event) => {
        if (socket === ws) socket = null;
        if (event.code === TAKEN_OVER) {
          // Reconnecting now would take the connection back from the newer tab.
          takenOver = true;
          status('其他分頁接手中，切回這頁會接回來', 'off');
          return;
        }
        status('未連線，重試中', 'off');
        setTimeout(connect, RECONNECT_MS);
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (takenOver && document.visibilityState === 'visible') {
        takenOver = false;
        connect();
      }
    });

    connect();
    return { hello };
  }

  window.GameKit = { connectBridge };
})();
