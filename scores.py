"""Guess parsing and per-player scoreboard with JSON persistence."""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from pathlib import Path

log = logging.getLogger(__name__)

MAX_TOKENS_PER_MESSAGE = 10
MAX_CJK_LENGTH = 20
MAX_LATIN_LENGTH = 64
MAX_MIXED_LENGTH = 30

_SEPARATORS = re.compile(r"[,，、;；/]+")
_CJK = "一-鿿"
# ASCII letters plus accented Latin letters (U+00C0-U+024F without the signs × and ÷).
_LATIN_LETTER = "A-Za-zÀ-ÖØ-öø-ɏ"
# Chinese names, possibly with digits such as "台北101", a long school name, or a dash,
# times sign or middle dot inside a name ("臺南夏日音樂節-將軍吼", "25×40藝文空間", "肆·我").
_CJK_WORD = re.compile(rf"^(?=.*[{_CJK}])[{_CJK}0-9·×-]{{1,{MAX_CJK_LENGTH}}}$")
# One word of a romanized name such as "Taipei Main Station", "Int'l", "S2O", "Bogotá",
# "Oh!", "Urban+" or "mini@amba"; it starts with a letter or digit, so "!rank" is no word.
_LATIN_WORD = re.compile(rf"^(?=.*[{_LATIN_LETTER}])[{_LATIN_LETTER}0-9][{_LATIN_LETTER}0-9'.&@+!·×-]*$")
# A bare number or a lone mark joins the English words around it ("Super 346", "Pub & Bar").
_NUMBER = re.compile(r"^[0-9]+$")
_JOINER = re.compile(r"^[&@+×·-]$")
# Chinese and Latin letters in one word, such as "Legacy台中" (a chain's branch).
_MIXED_WORD = re.compile(
    rf"^(?=.*[{_CJK}])(?=.*[{_LATIN_LETTER}])[{_CJK}{_LATIN_LETTER}0-9'.&·×-]{{1,{MAX_MIXED_LENGTH}}}$"
)


def _split_chunk(chunk: str) -> list[tuple[str, str]] | None:
    """Split one comma-free chunk into (answer, kind) pairs, kind being "latin", "cjk" or "mixed".

    Consecutive English words form one answer.
    """
    answers: list[tuple[str, str]] = []
    latin_run: list[str] = []

    def flush() -> bool:
        if latin_run:
            phrase = " ".join(latin_run)
            # Numbers and marks only count next to a real word: "346" alone is chat.
            has_word = any(_LATIN_WORD.match(w) for w in latin_run)
            latin_run.clear()
            if not has_word or not 2 <= len(phrase) <= MAX_LATIN_LENGTH:
                return False
            answers.append((phrase, "latin"))
        return True

    for word in chunk.split():
        if _LATIN_WORD.match(word) or _NUMBER.match(word) or (latin_run and _JOINER.match(word)):
            latin_run.append(word)
        elif _CJK_WORD.match(word) or _MIXED_WORD.match(word):
            # Chinese and mixed-script words are answers on their own.
            if not flush():
                return None
            answers.append((word, "cjk" if _CJK_WORD.match(word) else "mixed"))
        else:
            return None
    if not flush():
        return None
    return answers


def parse_guess_words(text: str) -> list[list[tuple[str, str]]]:
    """Split a chat message like parse_guesses, keeping where the commas were and each answer's script.

    Returns one list per comma-separated part, holding (answer, kind) in order,
    kind being "latin", "cjk" or "mixed": "Clash 高雄, 大庫" gives
    [[("Clash", "latin"), ("高雄", "cjk")], [("大庫", "cjk")]]. join_scripts turns a
    part into guesses. The same rules and limits as in parse_guesses apply, and a
    message that is not guesses gives []. Repeated answers are kept.
    """
    parts: list[list[tuple[str, str]]] = []
    for chunk in _SEPARATORS.split(unicodedata.normalize("NFKC", text).strip()):
        words = _split_chunk(chunk)
        if words is None:
            return []
        if words:
            parts.append(words)
    if sum(len(words) for words in parts) > MAX_TOKENS_PER_MESSAGE:
        return []
    return parts


async def join_scripts(words: list[tuple[str, str]], known: Callable[[str], Awaitable[bool]]) -> list[str]:
    """Turn one part from parse_guess_words into guesses.

    An English answer and the Chinese word next to it ("Clash 高雄", "高雄 Clash")
    become one guess, joined with a space, when known(joined) says the pair is an
    answer and the two words are not both answers on their own ("北流 Live House D"
    stays two guesses, worth two points). English pairs with the Chinese word after
    it first, so "河岸留言 Clash 高雄" gives "河岸留言" and "Clash 高雄". Each text is
    passed to known at most once per call; its errors propagate.
    """
    answers: dict[str, bool] = {}

    async def is_answer(text: str) -> bool:
        if text not in answers:
            answers[text] = await known(text)
        return answers[text]

    async def is_one_answer(first: str, second: str) -> bool:
        return await is_answer(f"{first} {second}") and not (await is_answer(first) and await is_answer(second))

    guesses: list[str] = []
    i = 0
    while i < len(words):
        text, kind = words[i]
        if i + 1 < len(words) and {kind, words[i + 1][1]} == {"latin", "cjk"}:
            following = words[i + 1][0]
            # Chinese, English, Chinese: the English word may belong with the Chinese word after it.
            taken = (
                kind == "cjk"
                and i + 2 < len(words)
                and words[i + 2][1] == "cjk"
                and await is_one_answer(following, words[i + 2][0])
            )
            if not taken and await is_one_answer(text, following):
                guesses.append(f"{text} {following}")
                i += 2
                continue
        guesses.append(text)
        i += 1
    return guesses


def parse_guesses(text: str) -> list[str]:
    """Split a chat message into guesses.

    Chinese answers are separated by spaces or commas. English words next to
    each other form one answer ("Taipei Main Station"), so several English
    answers need commas ("Taipei, Banqiao"). English words may carry digits,
    accents and the marks found in names ("S2O", "Bogotá", "Oh!", "mini@amba"),
    and a bare number or a lone & @ + × · - joins the English words around it
    ("Super 346", "Pub & Bar"). A word mixing Chinese and English ("Legacy台中")
    is one answer by itself. A message with anything else (links, numbers or
    marks with no word next to them, other punctuation, emoji, kana) is ignored
    as a whole.

    The text goes through Unicode NFKC before it is split, so full-width letters,
    digits, commas and spaces count as their ASCII forms and a letter plus a
    combining accent becomes one accented letter. The answers returned are the
    NFKC text.
    """
    # Keep order, drop duplicates within one message.
    return list(dict.fromkeys(answer for words in parse_guess_words(text) for answer, _ in words))


@dataclass
class PlayerStats:
    name: str
    points: int = 0
    correct: int = 0
    attempts: int = 0
    # Guesses someone else had already unlocked (the crying-face reaction).
    repeats: int = 0


# Scores saved before they were split per game end up under this name.
LEGACY_GAME = "mixed"
FILE_VERSION = 2


def _rank(players: dict[int, PlayerStats], n: int) -> list[tuple[int, PlayerStats]]:
    """Best players first: most points, then most correct guesses, then fewest tries."""
    ranked = sorted(players.items(), key=lambda item: (-item[1].points, -item[1].correct, item[1].attempts))
    return [(uid, s) for uid, s in ranked if s.points > 0][:n]


class Scoreboard:
    """Separate per-player scores for each game (keyed by the game's URL name)."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = path
        self.games: dict[str, dict[int, PlayerStats]] = {}
        if path is not None and path.exists():
            self._load(path)

    def record(self, game: str, user_id: int, name: str, gained: int, already: bool = False) -> PlayerStats:
        """Record one guess; gained is the number of items it unlocked.

        already marks a guess that someone else had unlocked before.
        """
        players = self.games.setdefault(game, {})
        stats = players.setdefault(user_id, PlayerStats(name=name))
        stats.name = name
        stats.attempts += 1
        if gained > 0:
            stats.correct += 1
            stats.points += gained
        elif already:
            stats.repeats += 1
        self._save()
        return stats

    def top(self, game: str, n: int = 10) -> list[tuple[int, PlayerStats]]:
        return _rank(self.games.get(game, {}), n)

    def top_all(
        self, n: int = 10, exclude: tuple[str, ...] = (LEGACY_GAME,)
    ) -> list[tuple[int, PlayerStats]]:
        """Rank players by their totals across every game except the excluded ones.

        The returned stats are new objects; the stored per-game stats stay as they are.
        A player's name comes from the last game (in stored order) they appear in.
        """
        totals: dict[int, PlayerStats] = {}
        for game, players in self.games.items():
            if game in exclude:
                continue
            for user_id, stats in players.items():
                total = totals.setdefault(user_id, PlayerStats(name=stats.name))
                total.name = stats.name
                total.points += stats.points
                total.correct += stats.correct
                total.attempts += stats.attempts
                total.repeats += stats.repeats
        return _rank(totals, n)

    def top_repeats(self, game: str, n: int = 10) -> list[tuple[int, PlayerStats]]:
        """Players who most often guessed something already unlocked."""
        ranked = sorted(self.games.get(game, {}).items(), key=lambda item: -item[1].repeats)
        return [(uid, s) for uid, s in ranked if s.repeats > 0][:n]

    def reset(self, game: str | None = None) -> None:
        """Clear one game's scores, or every game's when game is None."""
        if game is None:
            self.games.clear()
        else:
            self.games.pop(game, None)
        self._save()

    def _load(self, path: Path) -> None:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if raw.get("version") == FILE_VERSION:
                games = raw["games"]
            else:
                # Old files held one flat board for every game played.
                games = {LEGACY_GAME: raw} if raw else {}
            self.games = {
                game: {int(uid): PlayerStats(**data) for uid, data in players.items()}
                for game, players in games.items()
            }
        except (OSError, ValueError, TypeError, AttributeError, KeyError):
            # Keep the broken file for inspection and start from an empty board.
            backup = path.with_name(path.name + ".bad")
            log.exception("could not read %s; moved it to %s and starting empty", path, backup)
            path.replace(backup)
            self.games = {}

    def _save(self) -> None:
        if self.path is None:
            return
        data = {
            "version": FILE_VERSION,
            "games": {
                game: {str(uid): asdict(s) for uid, s in players.items()}
                for game, players in self.games.items()
            },
        }
        tmp = self.path.with_suffix(".tmp")
        try:
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(self.path)
        except OSError:
            # Scores stay in memory; losing one write must not stop the game.
            log.exception("could not save scores to %s", self.path)
