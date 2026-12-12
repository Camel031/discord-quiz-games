import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGES = ['privacy', 'terms', 'credits'];
const SECTIONS = {
  privacy: ['operator', 'data', 'visibility', 'retention', 'deletion', 'third-parties', 'changes'],
  terms: ['service', 'rules', 'blocking', 'availability', 'content', 'liability', 'changes', 'contact'],
  credits: ['universities', 'livehouses', 'festivals', 'wristbands'],
};
const CONTACT = 'contact@camel0311.dev';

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

test('every page is in Traditional Chinese and has its sections', () => {
  for (const page of PAGES) {
    assert.match(html[page], /<html lang="zh-Hant">/);
    for (const id of SECTIONS[page]) section(page, id);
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

test('the privacy policy says that the block list outlives the other deletions', () => {
  assert.ok(section('privacy', 'deletion').includes('封鎖名單'));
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
