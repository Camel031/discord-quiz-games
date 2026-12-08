import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { joinScripts, parseGuessWords } from "../../games/shared/guesswords.js";

const cases = JSON.parse(readFileSync("tests/fixtures/guess_words.json", "utf8"));

// Same fake as the Python `join` helper: returns the guesses and the texts asked about.
async function join(text, known) {
  const asked = [];
  const [words] = parseGuessWords(text);
  const guesses = await joinScripts(words, async (candidate) => {
    asked.push(candidate);
    return known.has(candidate);
  });
  return { guesses, asked };
}

test("shared cases are present", () => {
  assert.ok(cases.parse.length > 0);
  assert.ok(cases.join.length > 0);
});

for (const c of cases.parse) {
  test(`parseGuessWords: ${JSON.stringify(c.text)}`, () => {
    assert.deepEqual(parseGuessWords(c.text), c.parts);
  });
}

for (const c of cases.join) {
  test(`joinScripts: ${JSON.stringify(c.text)}`, async () => {
    const { guesses, asked } = await join(c.text, new Set(c.known));
    assert.deepEqual(guesses, c.guesses);
    if ("asked" in c) assert.deepEqual(asked, c.asked);
  });
}

test("joinScripts rejects when known throws", async () => {
  const [words] = parseGuessWords("Clash 高雄");
  await assert.rejects(
    joinScripts(words, async () => {
      throw new Error("page went away");
    }),
    /page went away/,
  );
});

test("joinScripts asks each text once", async () => {
  const { asked } = await join("河岸留言 Clash 高雄", new Set(["河岸留言", "Clash 高雄"]));
  assert.equal(asked.length, new Set(asked).size);
});
