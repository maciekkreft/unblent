"""thought-records' server module (architecture.md 5): the far end of the replicated
thought-records fact. Every route needs a signed-in user (require_user) and resolves that
user's own SQLite file, so isolation holds by construction and the code reads as if for
a single user. version is assigned here. The last write wins, so a write is never
refused for a stale base; a delete always wins (5), so a write onto a tombstone comes
back as the tombstone rather than reviving it, except a restore write, which names the
tombstone's own version.
"""

import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from server.user import require_user, user_dir

router = APIRouter()

_SCHEMA = (Path(__file__).parent / "schema.sql").read_text()

_ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
_DAY = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
_TEXTS = ("situation", "thought", "balanced")

# A body that is not what the route takes is refused with this fixed reply rather than
# FastAPI's 422, which would echo the body back.
_BAD = {"error": "bad-request"}


# `with connection:` alone leaves the handle open until the cycle collector reaches it,
# which ran the server out of file descriptors on Python 3.14; closing when the block
# ends keeps one handle per request.
@contextmanager
def _connect(user_id: str) -> Iterator[sqlite3.Connection]:
    connection = sqlite3.connect(user_dir(user_id) / "thought-records.db")
    connection.row_factory = sqlite3.Row
    connection.executescript(_SCHEMA)
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def _is_id(value) -> bool:
    return isinstance(value, str) and bool(_ULID.match(value))


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_axis(value) -> bool:
    return value is None or (_is_number(value) and -1 <= value <= 1)


def _is_emotion(value) -> bool:
    return value is None or (
        isinstance(value, dict)
        and set(value) == {"word", "energy", "pleasantness", "mapped"}
        and isinstance(value["word"], str)
        and value["word"].strip() != ""
        and _is_axis(value["energy"])
        and _is_axis(value["pleasantness"])
        and isinstance(value["mapped"], bool)
    )


def _is_rating(value) -> bool:
    return value is None or (isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 100 and value % 5 == 0)


def _is_suggestion(value) -> bool:
    return value is None or (
        isinstance(value, dict) and set(value) == {"option", "sure"} and _is_id(value["option"]) and isinstance(value["sure"], bool)
    )


def _stored(text: str | None, valid) -> dict | None:
    # What cannot be read counts as none, so one bad row cannot fail a pull.
    try:
        value = json.loads(text) if text else None
    except ValueError:
        return None
    return value if valid(value) else None


def _dumped(value: dict | None) -> str | None:
    return None if value is None else json.dumps(value, sort_keys=True)


def _record(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "day": row["day"],
        "situation": row["situation"],
        "thought": row["thought"],
        "emotion": _stored(row["emotion"], _is_emotion),
        "before": row["before_strength"],
        "trap": row["trap"],
        "suggestion": _stored(row["suggestion"], _is_suggestion),
        "balanced": row["balanced"],
        "after": row["after_strength"],
        "version": row["version"],
        "deleted": bool(row["deleted"]),
    }


# The columns a write sets, in one order, so what a write brought and what a row holds
# compare as tuples.
_COLUMNS = ("situation", "thought", "emotion", "before_strength", "trap", "suggestion", "balanced", "after_strength")


def _held(row: sqlite3.Row) -> tuple:
    record = _record(row)
    return (
        record["situation"],
        record["thought"],
        _dumped(record["emotion"]),
        record["before"],
        record["trap"],
        _dumped(record["suggestion"]),
        record["balanced"],
        record["after"],
    )


def _next_seq(connection: sqlite3.Connection) -> int:
    return connection.execute("SELECT COALESCE(MAX(seq), 0) FROM thought_records").fetchone()[0] + 1


def _reread(connection: sqlite3.Connection, record_id: str) -> dict:
    return _record(connection.execute("SELECT * FROM thought_records WHERE id = ?", (record_id,)).fetchone())


_SET = ", ".join(f"{column} = ?" for column in _COLUMNS)


@router.put("/{record_id}")
async def put_thought_record(record_id: str, request: Request, user_id: str = Depends(require_user)):
    try:
        payload = await request.json()
    except ValueError:
        payload = None
    if not (_is_id(record_id) and isinstance(payload, dict)):
        return JSONResponse(_BAD, status_code=400)
    day, base, deleted = payload.get("day"), payload.get("baseVersion"), payload.get("deleted", False)
    emotion, suggestion, trap = payload.get("emotion"), payload.get("suggestion"), payload.get("trap")
    before, after = payload.get("before"), payload.get("after")
    valid = (
        isinstance(day, str)
        and bool(_DAY.match(day))
        and all(isinstance(payload.get(key), str) for key in _TEXTS)
        and _is_emotion(emotion)
        and _is_rating(before)
        and _is_rating(after)
        and (trap is None or _is_id(trap))
        and _is_suggestion(suggestion)
        and (base is None or (isinstance(base, int) and not isinstance(base, bool) and base >= 1))
        and isinstance(deleted, bool)
    )
    if not valid:
        return JSONResponse(_BAD, status_code=400)
    values = (
        payload["situation"],
        payload["thought"],
        _dumped(emotion),
        before,
        trap,
        _dumped(suggestion),
        payload["balanced"],
        after,
    )
    with _connect(user_id) as connection:
        row = connection.execute("SELECT * FROM thought_records WHERE id = ?", (record_id,)).fetchone()
        if row is None:
            # A new id is an idempotent upsert of the browser's own ULID (5): it continues
            # from the base the client held, or 1, so a thought record made signed out
            # arrives with its history. A tombstone can be born here, for one deleted
            # before upload.
            connection.execute(
                f"INSERT INTO thought_records (id, day, {', '.join(_COLUMNS)}, version, seq, deleted)"
                f" VALUES (?, ?, {', '.join('?' for _ in _COLUMNS)}, ?, ?, ?)",
                (record_id, day, *values, (base or 0) + 1, _next_seq(connection), int(deleted)),
            )
            return _reread(connection, record_id)
        # A restore write (5, Undo in 12) names the tombstone's own version as its base and
        # brings the thought record back as a new version. Any other write onto a
        # tombstone, or a second delete, returns the tombstone unchanged.
        if row["deleted"]:
            if not deleted and base == row["version"]:
                connection.execute(
                    f"UPDATE thought_records SET {_SET}, version = ?, seq = ?, deleted = 0 WHERE id = ?",
                    (*values, row["version"] + 1, _next_seq(connection), record_id),
                )
                return _reread(connection, record_id)
            return _record(row)
        # What the server already holds is not a change: no new version and no new seq,
        # so a resend of a write already applied is harmless.
        if not deleted and values == _held(row):
            return _record(row)
        connection.execute(
            f"UPDATE thought_records SET {_SET}, version = ?, seq = ?, deleted = ? WHERE id = ?",
            (*values, row["version"] + 1, _next_seq(connection), int(deleted), record_id),
        )
        return _reread(connection, record_id)


@router.get("")
def list_thought_records(since: str = "0", user_id: str = Depends(require_user)):
    if not since.isdigit():
        return JSONResponse(_BAD, status_code=400)
    after = int(since)
    with _connect(user_id) as connection:
        rows = connection.execute("SELECT * FROM thought_records WHERE seq > ? ORDER BY seq", (after,)).fetchall()
    cursor = rows[-1]["seq"] if rows else after
    return {"thoughtRecords": [_record(row) for row in rows], "cursor": cursor}
