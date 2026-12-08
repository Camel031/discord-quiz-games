import asyncio
import types
from typing import Any

from bot import GuessBot
from bridge import BridgeError, GameBridge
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

    def __init__(self, answers: set[str], check_error: str = "") -> None:
        self.answers = answers
        self.check_error = check_error
        self.checked: list[str] = []
        self.submitted: list[str] = []

    async def check(self, text: str) -> bool:
        self.checked.append(text)
        if self.check_error:
            raise BridgeError(self.check_error)
        return text in self.answers

    async def submit(self, text: str, owner: Any = None, author: str = "") -> dict[str, Any]:
        already = text in self.submitted and text in self.answers
        self.submitted.append(text)
        correct = text in self.answers and not already
        status = "already" if already else "correct" if correct else "wrong"
        return {"game": self.game, "status": status, "gained": int(correct), "message": ""}


def send_guess(bridge: FakeBridge, content: str) -> tuple[Scoreboard, FakeChannel]:
    board = Scoreboard()
    bot = GuessBot(channel_id=0, bridge=bridge, board=board, react=False)  # type: ignore[arg-type]
    # Let the offline notice through however long this machine has been up.
    bot._last_offline_notice = float("-inf")
    channel: Any = FakeChannel()
    channel.id = 5
    author = types.SimpleNamespace(bot=False, id=1, display_name="Alice")
    message: Any = types.SimpleNamespace(author=author, guild=object(), channel=channel, content=content)
    asyncio.run(bot.on_message(message))
    return board, channel


def test_english_name_and_chinese_word_are_one_guess_when_the_page_knows_them() -> None:
    bridge = FakeBridge({"Clash 高雄"})
    send_guess(bridge, "Clash 高雄")
    assert bridge.checked == ["Clash 高雄", "Clash"]
    assert bridge.submitted == ["Clash 高雄"]


def test_pair_the_page_does_not_know_is_guessed_word_by_word() -> None:
    bridge = FakeBridge({"台北"})
    send_guess(bridge, "台北 Banqiao")
    assert bridge.checked == ["台北 Banqiao"]
    assert bridge.submitted == ["台北", "Banqiao"]


def test_words_of_one_script_are_guessed_without_asking() -> None:
    bridge = FakeBridge({"大庫", "小庫"})
    send_guess(bridge, "大庫 小庫")
    assert bridge.checked == []
    assert bridge.submitted == ["大庫", "小庫"]


def test_branch_after_another_answer_is_still_joined() -> None:
    bridge = FakeBridge({"河岸留言", "Clash 高雄"})
    send_guess(bridge, "河岸留言 Clash 高雄")
    assert bridge.submitted == ["河岸留言", "Clash 高雄"]


def test_same_text_twice_in_one_message_is_guessed_once() -> None:
    bridge = FakeBridge({"台大"})
    board, _ = send_guess(bridge, "台大 NTU 台大")
    assert bridge.submitted == ["台大", "NTU"]
    stats = board.games["livehouses"][1]
    assert (stats.attempts, stats.repeats) == (2, 0)


def test_failed_check_stops_the_message_and_tells_the_chat() -> None:
    bridge = FakeBridge({"Clash 高雄"}, check_error="game page disconnected")
    _, channel = send_guess(bridge, "Clash 高雄")
    assert bridge.submitted == []
    assert len(channel.sent) == 1 and "game page disconnected" in channel.sent[0]
