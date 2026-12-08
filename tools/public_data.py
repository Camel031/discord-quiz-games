"""The public half of each game's data: ids, coordinates and regions, with no names, aliases or hints."""

from __future__ import annotations

import json
from pathlib import Path

PUBLIC_FIELDS: dict[str, tuple[str, ...]] = {
    "universities": ("id", "category", "county", "lat", "lon"),
    "livehouses": ("id", "category", "category_label", "city", "lat", "lon"),
    "festivals": ("id", "genre", "genre_label", "city", "status", "lat", "lon"),
}


def records_of(game: str, answers: list[dict] | dict) -> list[dict]:
    """The list of items inside a game's answers file (live houses keep theirs under "venues")."""
    if game == "livehouses":
        assert isinstance(answers, dict)
        return answers["venues"]
    assert isinstance(answers, list)
    return answers


def public_items(game: str, answers: list[dict] | dict) -> list[dict]:
    """Each item reduced to its public fields, in the original order; festival bonus items are left out."""
    fields = PUBLIC_FIELDS[game]
    items = records_of(game, answers)
    if game == "festivals":
        items = [item for item in items if not item["bonus"]]
    return [{field: item[field] for field in fields} for item in items]


def write_public(game: str, answers: list[dict] | dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(public_items(game, answers), ensure_ascii=False, indent=1) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")
