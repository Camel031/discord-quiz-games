import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { COMMANDS } from '../../worker/commands.js';
import { API_BASE, USER_AGENT } from '../../worker/discord.js';
import { buildRegisterRequest, isMainModule, parseDevVars, run } from '../../tools/register_commands.mjs';

test('parseDevVars reads KEY=VALUE lines and skips blanks and comments', () => {
  const text = '# comment\n\nDEV_MODE=1\n  # indented comment\nDISCORD_APP_ID=123\n';
  assert.deepEqual(parseDevVars(text), { DEV_MODE: '1', DISCORD_APP_ID: '123' });
});

test('parseDevVars keeps values exactly as written, quotes included', () => {
  assert.deepEqual(parseDevVars('A="x y"\nB=\'z\'\nC=\n'), { A: '"x y"', B: "'z'", C: '' });
});

test('parseDevVars splits on the first = only and handles CRLF', () => {
  assert.deepEqual(parseDevVars('K=a=b==\r\nL=2\r\n'), { K: 'a=b==', L: '2' });
});

test('parseDevVars ignores lines without =', () => {
  assert.deepEqual(parseDevVars('garbage\nA=1\n=novalue\n'), { A: '1' });
});

test('buildRegisterRequest targets the guild commands endpoint with a bulk PUT', () => {
  const { url, init } = buildRegisterRequest({ appId: '111', guildId: '222', token: 'tok', commands: COMMANDS });
  assert.equal(url, `${API_BASE}/applications/111/guilds/222/commands`);
  assert.equal(init.method, 'PUT');
  assert.equal(init.headers.Authorization, 'Bot tok');
  assert.equal(init.headers['User-Agent'], USER_AGENT);
  assert.equal(init.headers['Content-Type'], 'application/json');
  // integration_types and contexts apply to global commands only, so a guild gets the rest.
  const sent = JSON.parse(init.body);
  assert.deepEqual(sent, COMMANDS.map(({ integration_types: _types, contexts: _contexts, ...rest }) => rest));
  for (const command of sent) {
    assert.equal('integration_types' in command, false, `${command.name} integration_types`);
    assert.equal('contexts' in command, false, `${command.name} contexts`);
  }
});

test('global registration has no guild in the url', () => {
  const { url, init } = buildRegisterRequest({ appId: '111', guildId: null, token: 'tok', commands: COMMANDS });
  assert.equal(url, `${API_BASE}/applications/111/commands`);
  assert.equal(init.method, 'PUT');
  assert.equal(init.headers.Authorization, 'Bot tok');
  assert.deepEqual(JSON.parse(init.body), COMMANDS);
});

test('only help and profile work in direct messages', () => {
  for (const command of COMMANDS) {
    assert.deepEqual(command.integration_types, [0], `${command.name} integration_types`);
    const expected = ['help', 'profile'].includes(command.name) ? [0, 1] : [0];
    assert.deepEqual(command.contexts, expected, `${command.name} contexts`);
  }
});

function scratchVars(content) {
  const dir = mkdtempSync(join(tmpdir(), 'regcmd-'));
  const path = join(dir, '.dev.vars');
  writeFileSync(path, content);
  return path;
}

function capture() {
  const lines = { out: [], err: [] };
  return { lines, out: (s) => lines.out.push(s), err: (s) => lines.err.push(s) };
}

test('run reports the missing variable name and exits 1 without calling Discord', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\n');
  const io = capture();
  const code = await run({ devVarsPath, fetchImpl: () => assert.fail('must not fetch'), ...io });
  assert.equal(code, 1);
  assert.match(io.lines.err.join('\n'), /DISCORD_GUILD_ID/);
  assert.doesNotMatch(io.lines.err.join('\n'), /secret-token/);
});

test('run reports a missing file as exit 1', async () => {
  const io = capture();
  const code = await run({ devVarsPath: join(tmpdir(), 'no-such-dir', '.dev.vars'), fetchImpl: () => assert.fail('no fetch'), ...io });
  assert.equal(code, 1);
});

test('run prints only command names on success', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\nDISCORD_GUILD_ID=3\n');
  const io = capture();
  const fetchImpl = async () => new Response(JSON.stringify(COMMANDS), { status: 200 });
  const code = await run({ devVarsPath, fetchImpl, ...io });
  assert.equal(code, 0);
  const printed = io.lines.out.join('\n');
  for (const { name } of COMMANDS) assert.match(printed, new RegExp(name));
  assert.doesNotMatch(printed, /secret-token/);
});

test('run prints the HTTP status and a truncated body but not the token on failure', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\nDISCORD_GUILD_ID=3\n');
  const io = capture();
  const fetchImpl = async () => new Response(`{"message":"401: Unauthorized"}${'x'.repeat(2000)}`, { status: 401 });
  const code = await run({ devVarsPath, fetchImpl, ...io });
  assert.equal(code, 1);
  const printed = io.lines.err.join('\n');
  assert.match(printed, /401/);
  assert.match(printed, /Unauthorized/);
  assert.ok(printed.length < 600, `body not truncated (${printed.length})`);
  assert.doesNotMatch(printed, /secret-token/);
});

test('run reports a thrown fetch as Request failed without the token', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\nDISCORD_GUILD_ID=3\n');
  const io = capture();
  const code = await run({ devVarsPath, fetchImpl: async () => { throw new Error('boom'); }, ...io });
  assert.equal(code, 1);
  const printed = io.lines.err.join('\n');
  assert.match(printed, /Request failed: boom/);
  assert.doesNotMatch(printed, /secret-token/);
});

function recordingFetch(responseBody) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(responseBody, { status: 200 });
  };
  return { calls, fetchImpl };
}

test('clear-guild sends an empty list to the guild', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\nDISCORD_GUILD_ID=3\n');
  const io = capture();
  const { calls, fetchImpl } = recordingFetch('[]');
  const code = await run({ args: ['--clear-guild'], devVarsPath, fetchImpl, ...io });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${API_BASE}/applications/1/guilds/3/commands`);
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), []);
  assert.match(io.lines.out.join('\n'), /cleared/);
  assert.doesNotMatch([...io.lines.out, ...io.lines.err].join('\n'), /secret-token/);
});

test('global mode does not need DISCORD_GUILD_ID', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\n');
  const io = capture();
  const { calls, fetchImpl } = recordingFetch(JSON.stringify(COMMANDS));
  const code = await run({ args: ['--global'], devVarsPath, fetchImpl, ...io });
  assert.equal(code, 0, io.lines.err.join('\n'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${API_BASE}/applications/1/commands`);
  assert.deepEqual(JSON.parse(calls[0].init.body), COMMANDS);
  const printed = io.lines.out.join('\n');
  for (const { name } of COMMANDS) assert.match(printed, new RegExp(name));
  assert.doesNotMatch([...io.lines.out, ...io.lines.err].join('\n'), /secret-token/);
});

test('run rejects an unknown or second mode argument without calling Discord', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\nDISCORD_GUILD_ID=3\n');
  for (const args of [['--globl'], ['--global', '--clear-guild']]) {
    const io = capture();
    const code = await run({ args, devVarsPath, fetchImpl: () => assert.fail('must not fetch'), ...io });
    assert.equal(code, 1, args.join(' '));
    assert.match(io.lines.err.join('\n'), /Usage/);
  }
});

test('--vars reads another file', async () => {
  const defaultPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=default-token\n');
  const otherPath = scratchVars('DISCORD_APP_ID=9\nDISCORD_TOKEN=other-token\n');
  const io = capture();
  const { calls, fetchImpl } = recordingFetch(JSON.stringify(COMMANDS));
  const code = await run({ args: ['--global', '--vars', otherPath], devVarsPath: defaultPath, fetchImpl, ...io });
  assert.equal(code, 0, io.lines.err.join('\n'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${API_BASE}/applications/9/commands`);
  assert.equal(calls[0].init.headers.Authorization, 'Bot other-token');
  assert.doesNotMatch([...io.lines.out, ...io.lines.err].join('\n'), /other-token|default-token/);
});

test('--vars works before the mode flag and without one', async () => {
  const otherPath = scratchVars('DISCORD_APP_ID=9\nDISCORD_TOKEN=other-token\nDISCORD_GUILD_ID=7\n');
  const { calls, fetchImpl } = recordingFetch(JSON.stringify(COMMANDS));
  const io = capture();
  assert.equal(await run({ args: ['--vars', otherPath, '--clear-guild'], fetchImpl, ...io }), 0, io.lines.err.join('\n'));
  assert.equal(calls[0].url, `${API_BASE}/applications/9/guilds/7/commands`);
  assert.equal(await run({ args: ['--vars', otherPath], fetchImpl, ...io }), 0, io.lines.err.join('\n'));
  assert.equal(calls[1].url, `${API_BASE}/applications/9/guilds/7/commands`);
});

test('--vars needs a path and may appear once', async () => {
  const devVarsPath = scratchVars('DISCORD_APP_ID=1\nDISCORD_TOKEN=secret-token\nDISCORD_GUILD_ID=3\n');
  for (const args of [['--vars'], ['--global', '--vars'], ['--vars', '--global'], ['--vars', devVarsPath, '--vars', devVarsPath]]) {
    const io = capture();
    const code = await run({ args, devVarsPath, fetchImpl: () => assert.fail('must not fetch'), ...io });
    assert.equal(code, 1, args.join(' '));
    assert.match(io.lines.err.join('\n'), /Usage/);
  }
});

test('a missing --vars file is reported by name without calling Discord', async () => {
  const io = capture();
  const missing = join(tmpdir(), 'no-such-dir', '.dev.vars.production');
  const code = await run({ args: ['--vars', missing], fetchImpl: () => assert.fail('no fetch'), ...io });
  assert.equal(code, 1);
  assert.match(io.lines.err.join('\n'), /\.dev\.vars\.production/);
});

test('isMainModule matches the entry script through a symlink and rejects other modules', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ismain-'));
  const real = join(dir, 'real.mjs');
  writeFileSync(real, '');
  const link = join(dir, 'link.mjs');
  try {
    symlinkSync(real, link);
  } catch {
    t.skip('cannot create symlinks here');
    return;
  }
  const realUrl = pathToFileURL(realpathSync(real)).href;
  assert.equal(isMainModule(realUrl, real), true);
  assert.equal(isMainModule(realUrl, link), true);
  assert.equal(isMainModule(realUrl, join(dir, 'other.mjs')), false);
  assert.equal(isMainModule(realUrl, undefined), false);
});

test('isMainModule ignores drive-letter case on Windows', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ismain-'));
  const file = join(dir, 'a.mjs');
  writeFileSync(file, '');
  const flipped = file[0] === file[0].toLowerCase() ? file[0].toUpperCase() + file.slice(1) : file[0].toLowerCase() + file.slice(1);
  assert.equal(isMainModule(pathToFileURL(realpathSync(file)).href, flipped), true);
});

test('importing the module from a test does not run it', () => {
  const toolUrl = new URL('../../tools/register_commands.mjs', import.meta.url).href;
  assert.equal(isMainModule(toolUrl, process.argv[1]), false);
});
