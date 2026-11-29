import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

// The server module, tested against the check's throwaway server with a forged session
// cookie (an HMAC over the user id under SESSION_SECRET). Each test has its own user,
// hence its own thought-records.db (5).
const BASE_URL = process.env.UNBLENT_URL;
assert.ok(BASE_URL, "UNBLENT_URL must be set");
const SECRET = process.env.SESSION_SECRET;
assert.ok(SECRET, "SESSION_SECRET must be set (checks/check.py reads it from .env)");
assert.ok(process.env.UNBLENT_DATA, "UNBLENT_DATA must name a throwaway data directory (checks/check.py sets it); never forge a cookie against the running server");

const cookieFor = (userId) =>
  `unblent_session=${userId}.${crypto.createHmac("sha256", SECRET).update(userId).digest("hex")}`;

let counter = 0;
const freshCookie = () => cookieFor(`thought-records-test-${Date.now()}-${counter++}`);

const ID = "01ARZ3NDEKTSV4RRFFQ69G5CP1";
const ID2 = "01ARZ3NDEKTSV4RRFFQ69G5CP2";
const TRAP = "01M6F0VJ1BAWPA1K3D771AQ3EJ";
const DAY = "2026-10-14";

const body = (over = {}) => ({
  day: DAY,
  situation: "Meeting ran late",
  thought: "They think I'm useless",
  emotion: { word: "Anxious", energy: 0.6, pleasantness: -0.7, mapped: true },
  before: 80,
  trap: null,
  suggestion: { option: TRAP, sure: true },
  balanced: "",
  after: null,
  baseVersion: null,
  deleted: false,
  ...over,
});
const put = (id, payload, cookie) =>
  fetch(`${BASE_URL}/api/thought-records/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(payload),
  });
const pull = (since, cookie) => fetch(`${BASE_URL}/api/thought-records?since=${since}`, { headers: cookie ? { Cookie: cookie } : {} });

test("every route needs a signed-in user", async () => {
  assert.equal((await put(ID, body())).status, 401);
  assert.equal((await pull(0)).status, 401);
});

test("a create continues from the base the browser held, keeps every part, and any later write wins", async () => {
  const cookie = freshCookie();
  const created = await (await put(ID, body({ baseVersion: 3 }), cookie)).json();
  const { baseVersion, deleted, ...parts } = body();
  assert.deepEqual(created, { id: ID, ...parts, version: 4, deleted: false });
  const res = await put(ID, body({ trap: TRAP, after: 35, balanced: "One meeting", baseVersion: 1 }), cookie);
  assert.equal(res.status, 200);
  const edited = await res.json();
  assert.deepEqual([edited.version, edited.trap, edited.after], [5, TRAP, 35], "a stale base is never refused");
  const again = await (await put(ID, body({ trap: TRAP, after: 35, balanced: "One meeting", baseVersion: 1 }), cookie)).json();
  assert.equal(again.version, 5, "the same content is not a new version");
  const cleared = await (await put(ID, body({ emotion: null, before: null, suggestion: null }), cookie)).json();
  assert.deepEqual([cleared.emotion, cleared.before, cleared.suggestion, cleared.version], [null, null, null, 6]);
});

test("a day is set when the thought record is born and never changes", async () => {
  const cookie = freshCookie();
  await put(ID, body(), cookie);
  const moved = await (await put(ID, body({ day: "2026-10-15", situation: "Moved" }), cookie)).json();
  assert.deepEqual([moved.day, moved.situation], [DAY, "Moved"]);
});

test("a delete is a tombstone that always wins and is pulled like a change", async () => {
  const cookie = freshCookie();
  await put(ID, body(), cookie);
  await put(ID2, body({ situation: "Other" }), cookie);
  const gone = await (await put(ID, body({ deleted: true, baseVersion: 1 }), cookie)).json();
  assert.deepEqual([gone.deleted, gone.version], [true, 2]);
  const late = await (await put(ID, body({ situation: "Revived" }), cookie)).json();
  assert.deepEqual([late.deleted, late.situation, late.version], [true, "Meeting ran late", 2], "a write onto a tombstone returns it");
  const restored = await (await put(ID, body({ situation: "Back", baseVersion: 2 }), cookie)).json();
  assert.deepEqual([restored.deleted, restored.situation, restored.version], [false, "Back", 3], "a restore write names the tombstone's version (5)");
  await put(ID, body({ deleted: true, baseVersion: 3 }), cookie);
  const all = await (await pull(0, cookie)).json();
  assert.deepEqual(all.thoughtRecords.map((c) => [c.id, c.deleted]), [[ID2, false], [ID, true]]);
  const later = await (await pull(all.cursor, cookie)).json();
  assert.deepEqual(later, { thoughtRecords: [], cursor: all.cursor });
});

test("a body that is not a thought record is refused with a fixed reply", async () => {
  const cookie = freshCookie();
  const bad = [
    body({ day: "14 Oct" }),
    body({ thought: 3 }),
    body({ balanced: null }),
    body({ before: 82 }),
    body({ after: 105 }),
    body({ before: true }),
    body({ trap: "mind reading" }),
    body({ emotion: { word: "", energy: 0, pleasantness: 0, mapped: true } }),
    body({ emotion: { word: "Calm", energy: 2, pleasantness: 0, mapped: true } }),
    body({ emotion: { word: "Calm" } }),
    body({ suggestion: { option: TRAP } }),
    body({ baseVersion: true }),
    body({ deleted: "no" }),
  ];
  for (const payload of bad) {
    const res = await put(ID, payload, cookie);
    assert.equal(res.status, 400, JSON.stringify(payload));
    assert.deepEqual(await res.json(), { error: "bad-request" });
  }
  assert.equal((await put("not-an-id", body(), cookie)).status, 400);
  assert.equal((await pull("x", cookie)).status, 400);
});

test("users never see each other's thought records", async () => {
  const a = freshCookie();
  const b = freshCookie();
  await put(ID, body(), a);
  assert.deepEqual((await (await pull(0, b)).json()).thoughtRecords, []);
});
