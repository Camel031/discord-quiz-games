import json
from pathlib import Path

import pytest

from tools.public_data import PUBLIC_FIELDS, public_items

GAMES = ["universities", "livehouses", "festivals"]


def answers_of(game: str) -> list[dict] | dict:
    return json.loads(Path(f"games/{game}/answers.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("game", GAMES)
def test_checked_in_public_file_matches_the_answers(game: str) -> None:
    public = json.loads(Path(f"games/{game}/public.json").read_text(encoding="utf-8"))
    assert public == public_items(game, answers_of(game))


@pytest.mark.parametrize("game", GAMES)
def test_public_items_carry_only_public_fields(game: str) -> None:
    for item in public_items(game, answers_of(game)):
        assert tuple(item) == PUBLIC_FIELDS[game]


def test_festival_bonus_items_are_not_public() -> None:
    answers = answers_of("festivals")
    public_ids = {item["id"] for item in public_items("festivals", answers)}
    assert public_ids == {f["id"] for f in answers if not f["bonus"]}
    assert len(public_ids) == 106
