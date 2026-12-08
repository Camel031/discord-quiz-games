import asyncio
import types
from typing import Any

from bot import GuessBot
from bridge import GameBridge
from scores import LEGACY_GAME, Scoreboard


class FakeChannel:
    """Records what the bot sends instead of talking to Discord."""

    def __init__(self) -> None:
        self.sent: list[str] = []

    async def send(self, text: str) -> None:
        self.sent.append(text)


def make_bot(board: Scoreboard) -> GuessBot:
    return GuessBot(channel_id=0, bridge=GameBridge(), board=board, react=True)


def run_command(bot: GuessBot, content: str) -> str:
    channel = FakeChannel()
    message: Any = types.SimpleNamespace(channel=channel, author=types.SimpleNamespace(id=1))
    asyncio.run(bot.handle_command(message, content))
    assert len(channel.sent) == 1
    return channel.sent[0]


def test_rank_all_lists_totals() -> None:
    board = Scoreboard()
    board.record("universities", 1, "alice", 3)
    board.record("world", 1, "alice", 2)
    board.record(LEGACY_GAME, 2, "bob", 50)
    reply = run_command(make_bot(board), "!rank all")
    assert "All games leaderboard" in reply
    assert "alice" in reply
    assert "5 pts" in reply
    assert "bob" not in reply
    assert "50 pts" not in reply


def test_rank_all_empty() -> None:
    reply = run_command(make_bot(Scoreboard()), "!rank all")
    assert "No correct answers yet." in reply


def test_help_lists_new_games() -> None:
    reply = run_command(make_bot(Scoreboard()), "!help")
    assert "livehouses" in reply
    assert "!rank all" in reply
    assert "LegacyTera" in reply


class FakeBridge:
    """Knows a fixed set of answers; records what the bot asks and guesses."""

    game = "livehouses"
    progress = None
    on_late_result = None

    def __init__(self, answers: set[str]) -> None:
        self.answers = answers
        self.checked: list[str] = []
        self.submitted: list[str] = []

    async def check(self, text: str) -> bool:
        self.checked.append(text)
        return text in self.answers

    async def submit(self, text: str, owner: Any = None, author: str = "") -> dict[str, Any]:
        self.submitted.append(text)
        correct = text in self.answers
        return {"game": self.game, "status": "correct" if correct else "wrong", "gained": int(correct), "message": ""}


def send_guess(answers: set[str], content: str) -> FakeBridge:
    bridge = FakeBridge(answers)
    bot = GuessBot(channel_id=0, bridge=bridge, board=Scoreboard(), react=False)  # type: ignore[arg-type]
    author = types.SimpleNamespace(bot=False, id=1, display_name="Alice")
    message: Any = types.SimpleNamespace(
        author=author, guild=object(), channel=types.SimpleNamespace(id=5), content=content
    )
    asyncio.run(bot.on_message(message))
    return bridge


def test_english_name_and_chinese_word_are_one_guess_when_the_page_knows_them() -> None:
    bridge = send_guess({"Clash 高雄"}, "Clash 高雄")
    assert bridge.checked == ["Clash 高雄"]
    assert bridge.submitted == ["Clash 高雄"]


def test_pair_the_page_does_not_know_is_guessed_word_by_word() -> None:
    bridge = send_guess({"台北"}, "台北 Banqiao")
    assert bridge.checked == ["台北 Banqiao"]
    assert bridge.submitted == ["台北", "Banqiao"]


def test_words_of_one_script_are_guessed_without_asking() -> None:
    bridge = send_guess({"大庫", "小庫"}, "大庫 小庫")
    assert bridge.checked == []
    assert bridge.submitted == ["大庫", "小庫"]
