import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';

const PAGES = ['privacy', 'terms', 'credits'];
const SECTIONS = {
  privacy: ['operator', 'data', 'visibility', 'lobby', 'leaderboard', 'retention', 'deletion', 'third-parties', 'changes'],
  terms: ['service', 'rules', 'blocking', 'availability', 'content', 'liability', 'changes', 'contact'],
  credits: ['universities', 'livehouses', 'festivals', 'wristbands'],
};
const CONTACT = 'contact@camel0311.dev';
// Each host the game pages load from, and what its item in the privacy policy must name.
const PROVIDERS = {
  'cdn.jsdelivr.net': 'jsDelivr',
  'cdnjs.cloudflare.com': 'cdnjs',
  'fonts.googleapis.com': 'Google Fonts',
  'fonts.gstatic.com': 'Google Fonts',
};

// Characters that only exist in Simplified Chinese, escaped so this file does not contain them.
const SIMPLIFIED = new RegExp(`[${[
  '\u53cc\u5b9e\u9a8c\u5e94\u8ba9\u4e2a\u6765\u56fd\u65f6\u4f1a\u957f\u5b66\u663e\u7ed9\u9519\u51b3',
  '\u542c\u89c6\u5173\u95f4\u7ecf\u8bbe\u8ba1\u8bba\u5355\u6d4b\u5907\u6807\u590d\u7f51\u7ea7\u9645',
  '\u7eed\u8fc7\u62a5\u8bae\u8fd8\u8fdb\u8fdc\u8fb9\u5934\u4f53\u7c7b\u9898\u8054\u6570\u4e1a\u5904',
  '\u961f\u9636\u4ea7\u8f7b\u7535\u673a\u52a8\u4e60\u53f7\u5f20\u7eb8\u5c81\u4e1c\u8f66\u4e3a\u53d1',
  '\u8bf4\u8bfb\u5199\u4e0e\u4e13\u52a1\u53d8\u6743\u672f\u6784\u89c1\u89c2\u8d1d\u9875\u98ce\u98de',
  '\u4e50\u4e70\u5356\u5e08\u95e8\u95ee\u95fb\u9a6c\u9e1f\u9c7c',
].join('')}]`, 'u');
const CHINESE_DASH = '\u2014\u2014';

const html = Object.fromEntries(
  PAGES.map((page) => [page, readFileSync(new URL(`../../games/about/${page}.html`, import.meta.url), 'utf8')]),
);

// The markup of one <section id="...">; the sections are not nested.
function section(page, id) {
  const match = html[page].match(new RegExp(`<section id="${id}">(.*?)</section>`, 's'));
  assert.ok(match, `${page}.html has no section #${id}`);
  return match[1];
}

const textOf = (markup) => markup.replace(/<[^>]+>/g, '').trim();

test('every page is in Traditional Chinese and every section has a heading and text', () => {
  for (const page of PAGES) {
    assert.match(html[page], /<html lang="zh-Hant">/);
    for (const id of SECTIONS[page]) {
      const [, heading, body] = section(page, id).match(/^\s*<h2>(.*?)<\/h2>(.*)$/s) ?? [];
      assert.ok(textOf(heading ?? ''), `${page}.html #${id} has no heading`);
      assert.ok(textOf((body ?? '').replace(/<h3>.*?<\/h3>/gs, '')), `${page}.html #${id} has no text`);
    }
  }
});

test('every page links to the other two', () => {
  for (const page of PAGES) {
    for (const other of PAGES) {
      if (other !== page) assert.ok(html[page].includes(`href="/about/${other}.html"`), `${page} links to ${other}`);
    }
  }
});

test('the policies name the contact address', () => {
  for (const page of ['privacy', 'terms']) assert.ok(html[page].includes(CONTACT), page);
  assert.ok(section('privacy', 'operator').includes(CONTACT));
  assert.ok(section('terms', 'contact').includes(CONTACT));
});

test('the privacy policy says that room records are kept for good', () => {
  assert.ok(section('privacy', 'retention').includes('永久'));
});

test('the privacy policy says that the block list outlives both kinds of deletion', () => {
  const parts = section('privacy', 'deletion').split('<h3>').slice(1);
  for (const trigger of ['<code>/profile delete</code>', '把 bot 移出伺服器']) {
    const part = parts.find((text) => text.includes(trigger));
    assert.ok(part, `no part of #deletion explains ${trigger}`);
    assert.ok(part.includes('封鎖名單'), `the part about ${trigger} does not name the block list`);
  }
});

test('the privacy policy names everyone the game pages load from', () => {
  const games = new URL('../../games/', import.meta.url);
  const pages = globSync('*/index.html', { cwd: games }).map((file) => readFileSync(new URL(file, games), 'utf8'));
  const hosts = new Set(pages.flatMap((page) => [...page.matchAll(/https?:\/\/([^/"'\s]+)/g)].map((m) => m[1])));
  const items = [...section('privacy', 'third-parties').matchAll(/<li>(.*?)<\/li>/gs)].map((m) => m[1]);
  assert.ok(hosts.size > 0);
  for (const host of hosts) {
    assert.ok(PROVIDERS[host], `add ${host} to the privacy policy and to PROVIDERS`);
    assert.ok(items.some((item) => item.includes(PROVIDERS[host])), `${host}: no item names ${PROVIDERS[host]}`);
  }
});

test('the privacy policy says what the lobby shows to strangers and how a room leaves it', () => {
  const text = textOf(section('privacy', 'lobby'));
  for (const part of ['/settings lobby', '伺服器名稱', '暱稱', '作答', '45 秒', '房間碼', '伺服器 ID']) assert.ok(text.includes(part), part);
});

// Ruling P-B32: guild_settings also holds the two switches and the server name.
test('the privacy policy lists every server setting and how long the server name stays', () => {
  const data = textOf(section('privacy', 'data'));
  const settings = data.slice(data.indexOf('伺服器設定'), data.indexOf('房間紀錄'));
  for (const part of ['身分組', '大廳', '總榜', '伺服器名稱', '關掉大廳之後名稱仍然保存', '移出']) {
    assert.ok(settings.includes(part), part);
  }
  const retention = textOf(section('privacy', 'retention'));
  assert.ok(retention.includes('關掉大廳不會刪除伺服器名稱'));
  assert.ok(textOf(section('privacy', 'leaderboard')).includes('名稱、分數與答對數'));
});

test('the privacy policy says who is on the leaderboard and how to leave it', () => {
  const text = textOf(section('privacy', 'leaderboard'));
  for (const part of ['/settings leaderboard', '/profile public', '/profile private', '/profile delete', '三位', '100 分', '台灣時間', '90 秒', '目前設為公開']) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(text.includes('移出'), 'removing the bot keeps the points');
});

test('the terms forbid alt accounts for the leaderboard', () => {
  assert.ok(textOf(section('terms', 'rules')).includes('分身'));
});

test('every game credits its border data', () => {
  for (const game of ['universities', 'livehouses', 'festivals']) {
    assert.ok(section('credits', game).includes('taiwan-atlas'), game);
    assert.ok(section('credits', game).includes('OpenStreetMap contributors'), game);
  }
});

test('no page names a governing law or a court', () => {
  for (const page of PAGES) assert.doesNotMatch(html[page], /準據法|管轄/);
});

test('no page has Simplified Chinese characters or Chinese dashes', () => {
  assert.match('\u56fd', SIMPLIFIED);
  for (const page of PAGES) {
    assert.doesNotMatch(html[page], SIMPLIFIED);
    assert.ok(!html[page].includes(CHINESE_DASH), page);
  }
});

// Until the owner has approved the text.
test('every page says at the top that it is a draft', () => {
  for (const page of PAGES) assert.match(html[page], /<body>\s*<p class="draft">草稿，尚未生效<\/p>/);
});
