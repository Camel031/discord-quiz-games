import { createLocalRoom } from './localroom.js';

/**
 * Run a game page opened on its own, outside the shell: the page keeps its own
 * local room, loaded from the game's rules.js and answers.json, and its own
 * Discord bridge connection. `view` is the page's window.gameView.
 * Rejects when the rules, the answers or the page itself fail to load.
 */
export async function runStandalone(view, { key }) {
  const room = createLocalRoom({ current: key });
  const [{ default: rules }, answers] = await Promise.all([
    import(new URL('rules.js', location.href)),
    loadAnswers(),
    view.ready,
  ]);
  room.add({ key, rules, answers });

  // A command that throws (an unknown action) becomes a rejected promise.
  const host = { send: (cmd) => new Promise((resolve) => resolve(room.command({ ...cmd, game: key }))) };
  view.load(room.snapshot(key), host);
  room.subscribe((event) => event.game === key && view.apply(event));

  try {
    GameKit.connectBridge({
      getGame: () => key,
      onGuess: (text, author) => room.guess(text, author),
      onCheck: (text) => room.check(text),
      onStatus: view.setStatus,
    });
  } catch (err) {
    console.error('[standalone] cannot start the Discord connection', err);
    view.setStatus('未連線（無法啟動連線）', 'off');
  }
}

async function loadAnswers() {
  const res = await fetch('answers.json');
  if (!res.ok) throw new Error(`answers.json: HTTP ${res.status}`);
  return res.json();
}
