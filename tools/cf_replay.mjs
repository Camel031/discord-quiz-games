// Send fake Discord messages to a local `wrangler dev` Worker, for trying a room without Discord.
//
// Usage:
//   node tools/cf_replay.mjs [--base http://127.0.0.1:8787] [--game universities] [--delay 1000] "TEXT:AUTHOR" ...
//
// Creates a dev room (POST /dev/rooms), prints the viewer and host URLs, waits for Enter, then
// sends each answer as a chat message every --delay milliseconds and prints its statuses.
// Needs DEV_MODE=1 in .dev.vars. Same idea as tools/dev_server.py --replay.

import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const say = (line) => console.log(line);

/** Split a "TEXT:AUTHOR" item at its last colon. */
function parseAnswer(value) {
  const at = value.lastIndexOf(':');
  const text = at < 0 ? '' : value.slice(0, at);
  const author = at < 0 ? '' : value.slice(at + 1);
  if (!text || !author) throw new Error(`expected TEXT:AUTHOR, got ${JSON.stringify(value)}`);
  return { text, author };
}

async function post(base, path, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${path} failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      base: { type: 'string', default: 'http://127.0.0.1:8787' },
      game: { type: 'string', default: 'universities' },
      delay: { type: 'string', default: '1000' },
    },
    allowPositionals: true,
  });
  const delay = Number(values.delay);
  if (!Number.isFinite(delay) || delay < 0) throw new Error(`bad --delay: ${values.delay}`);
  const answers = positionals.map(parseAnswer);
  const base = values.base.replace(/\/+$/, '');

  const { code, viewerUrl, hostUrl } = await post(base, '/dev/rooms', { game: values.game });
  say(`room ${code} (${values.game})`);
  say(`viewer: ${viewerUrl}`);
  say(`host:   ${hostUrl}`);
  if (answers.length === 0) return;

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await rl.question('Open the viewer page, then press Enter to send the answers. ');
  rl.close();

  for (const [index, { text, author }] of answers.entries()) {
    if (index > 0) await sleep(delay);
    const result = await post(base, `/dev/rooms/${code}/messages`, { authorId: `dev-${author}`, name: author, content: text });
    const outcome = result.ignored ? `ignored=${result.ignored}` : `statuses=${result.statuses.join(',') || 'none'}`;
    say(`message ${text} (${author}): ${outcome}`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
