import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { profileVisibilityCommand } from '../../worker/guildcommands.js';
import { deleteProfileData, getPublicUserIds, setProfile } from '../../worker/profiles.js';
import { applySchema } from './helpers.js';

beforeAll(() => applySchema(env.DB));

describe('profiles', () => {
  it('private keeps no name and public stores the current one again, scores stay', async () => {
    const interaction = (username) => ({ member: { user: { id: 'p-vis', username, global_name: username } } });
    const nameOf = async () => (await env.DB.prepare('SELECT display_name FROM profiles WHERE user_id = ?').bind('p-vis').first())?.display_name;
    await env.DB.prepare("INSERT INTO global_totals (user_id, game, points, correct, updated_at) VALUES ('p-vis', 'all', 7, 3, 1)").run();

    // A new row: private stores no name at all.
    await profileVisibilityCommand({ env, interaction: interaction('Carol'), isPublic: false });
    expect(await nameOf()).toBe('');
    await profileVisibilityCommand({ env, interaction: interaction('Carol'), isPublic: true });
    expect(await nameOf()).toBe('Carol');
    expect(await getPublicUserIds(env.DB, ['p-vis'])).toEqual(new Set(['p-vis']));

    // An existing row: private clears the name, public stores the name as it is now.
    await profileVisibilityCommand({ env, interaction: interaction('Carol2'), isPublic: false });
    expect(await nameOf()).toBe('');
    expect(await getPublicUserIds(env.DB, ['p-vis'])).toEqual(new Set());
    await profileVisibilityCommand({ env, interaction: interaction('Carol3'), isPublic: true });
    expect(await nameOf()).toBe('Carol3');

    const total = await env.DB.prepare("SELECT points FROM global_totals WHERE user_id = 'p-vis' AND game = 'all'").first();
    expect(total.points).toBe(7);
  });

  it('public and private profiles', async () => {
    const now = Date.now();
    await setProfile(env.DB, 'p-pub', { isPublic: true, displayName: 'Alice' }, now);
    await setProfile(env.DB, 'p-priv', { isPublic: false, displayName: 'Bob' }, now);
    expect(await getPublicUserIds(env.DB, ['p-pub', 'p-priv', 'p-none'])).toEqual(new Set(['p-pub']));

    // An upsert: the later choice wins and the name is replaced.
    await setProfile(env.DB, 'p-pub', { isPublic: false, displayName: 'Alice2' }, now + 1);
    await setProfile(env.DB, 'p-priv', { isPublic: true, displayName: 'Bob2' }, now + 1);
    expect(await getPublicUserIds(env.DB, ['p-pub', 'p-priv'])).toEqual(new Set(['p-priv']));
    const row = await env.DB.prepare('SELECT display_name FROM profiles WHERE user_id = ?').bind('p-priv').first();
    expect(row.display_name).toBe('Bob2');
    expect(await getPublicUserIds(env.DB, [])).toEqual(new Set());
  });

  it('more than 90 ids are checked in chunks', async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `chunk-${i}`);
    const now = Date.now();
    const publicIds = ids.filter((_, i) => i % 3 === 0);
    for (const id of publicIds) await setProfile(env.DB, id, { isPublic: true, displayName: id }, now);
    expect(await getPublicUserIds(env.DB, ids)).toEqual(new Set(publicIds));
  });

  it('deleting profile data removes the profile and the global scores of one player', async () => {
    const now = Date.now();
    await setProfile(env.DB, 'p-del', { isPublic: true, displayName: 'Del' }, now);
    await setProfile(env.DB, 'p-keep', { isPublic: true, displayName: 'Keep' }, now);
    for (const user of ['p-del', 'p-keep']) {
      await env.DB.prepare('INSERT INTO global_scores (user_id, game, day, points, correct, updated_at) VALUES (?, ?, ?, 1, 1, ?)')
        .bind(user, 'universities', '2026-12-18', now)
        .run();
    }
    for (const user of ['p-del', 'p-keep']) {
      await env.DB.prepare("INSERT INTO global_totals (user_id, game, points, correct, updated_at) VALUES (?, 'all', 1, 1, ?)").bind(user, now).run();
    }
    await deleteProfileData(env.DB, 'p-del');
    const totals = await env.DB.prepare("SELECT user_id FROM global_totals WHERE user_id IN ('p-del', 'p-keep')").all();
    expect(totals.results.map((r) => r.user_id)).toEqual(['p-keep']);
    expect(await getPublicUserIds(env.DB, ['p-del', 'p-keep'])).toEqual(new Set(['p-keep']));
    const left = await env.DB.prepare("SELECT user_id FROM global_scores WHERE user_id IN ('p-del', 'p-keep')").all();
    expect(left.results.map((r) => r.user_id)).toEqual(['p-keep']);
  });
});
