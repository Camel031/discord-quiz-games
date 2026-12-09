import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closeRoom,
  findOpenRoom,
  hashSecret,
  newHostSecret,
  newRoomCode,
  openRoom,
} from '../../worker/registry.js';
import { applySchema } from './helpers.js';

const open = (guildId, channelId, hostUserId = 'u1') =>
  openRoom(env.DB, { guildId, channelId, hostUserId, now: 1000 });

beforeAll(() => applySchema(env.DB));
beforeEach(() => env.DB.prepare('DELETE FROM rooms').run());

describe('room registry', () => {
  it('room codes are 10 lowercase letters or digits', () => {
    for (let i = 0; i < 1000; i++) expect(newRoomCode()).toMatch(/^[a-z0-9]{10}$/);
  });

  it('host secrets are 43 base64url characters', () => {
    expect(newHostSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('hashSecret is SHA-256 hex', async () => {
    expect(await hashSecret('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('one open room per channel', async () => {
    const first = await open('g1', 'c1');
    expect(first.code).toBeTypeOf('string');
    expect(await open('g1', 'c1')).toEqual({ existing: first.code });
  });

  it('two starts at once open one room', async () => {
    const results = await Promise.all([open('g1', 'c1'), open('g1', 'c1')]);
    const created = results.filter((r) => r.code);
    const existing = results.filter((r) => r.existing);
    expect(created).toHaveLength(1);
    expect(existing).toHaveLength(1);
    expect(existing[0].existing).toBe(created[0].code);
    const { results: rows } = await env.DB.prepare('SELECT code FROM rooms').all();
    expect(rows).toHaveLength(1);
  });

  it('an insert that went through but reported a failure still opens the room', async () => {
    // D1 stored the row, then the call failed (for example the reply was lost).
    const db = {
      prepare(sql) {
        const statement = env.DB.prepare(sql);
        if (!sql.startsWith('INSERT INTO rooms')) return statement;
        return {
          bind: (...args) => ({
            run: async () => {
              await statement.bind(...args).run();
              throw new Error('network connection lost');
            },
          }),
        };
      },
    };
    const opened = await openRoom(db, { guildId: 'g1', channelId: 'c1', hostUserId: 'u1', now: 1000 });
    expect(opened.code).toBeTypeOf('string');
    expect(await findOpenRoom(env.DB, opened.code)).toMatchObject({ code: opened.code, channelId: 'c1' });
  });

  it('three rooms per server', async () => {
    for (const c of ['c1', 'c2', 'c3']) expect((await open('g1', c)).code).toBeTypeOf('string');
    expect(await open('g1', 'c4')).toEqual({ full: 'guild' });
  });

  it('a closed room frees the channel', async () => {
    const { code } = await open('g1', 'c1');
    expect(await findOpenRoom(env.DB, code)).toMatchObject({ code, guildId: 'g1', channelId: 'c1' });
    await closeRoom(env.DB, code, 2000);
    expect(await findOpenRoom(env.DB, code)).toBeNull();
    expect((await open('g1', 'c1')).code).toBeTypeOf('string');
  });

  it('thirty rooms in total', async () => {
    const inserts = [];
    for (let i = 0; i < 30; i++) {
      inserts.push(
        env.DB.prepare(
          'INSERT INTO rooms (code, guild_id, channel_id, host_user_id, created_at) VALUES (?, ?, ?, ?, ?)',
        ).bind(`code${i}`, `guild${i}`, 'c', 'u', 1000 + i),
      );
    }
    await env.DB.batch(inserts);
    expect(await open('gx', 'c1')).toEqual({ full: 'total' });
  });
});
