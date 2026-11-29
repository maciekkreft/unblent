import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createActor, SimulatedClock } from "xstate";
import { Validator } from "@cfworker/json-schema";
import { machine } from "../machine.js";

// The actor is where decisions live (3.2): driven with a fake store, session ask and
// sync api, the shapes fact.js builds for real, and a simulated clock for the idle
// window the network waits for (thought-records/machine.js).
const SYNC_IDLE_MS = 2000;

const DAY = "2026-10-14";
const DAY2 = "2026-10-13";
const ID = "01ARZ3NDEKTSV4RRFFQ69G5CP1";
const ID2 = "01ARZ3NDEKTSV4RRFFQ69G5CP2";
const ID3 = "01ARZ3NDEKTSV4RRFFQ69G5CP3";
const TRAP = "01M6F0VJ1BAWPA1K3D771AQ3EJ";
const ANXIOUS = { word: "Anxious", energy: 0.6, pleasantness: -0.7, mapped: true };

const schema = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const changedSchema = new Validator(schema("../events/thought-record.changed.json"), "2020-12");
const listReply = new Validator(schema("../queries/list.json").reply, "2020-12");

const EMPTY = { situation: "", thought: "", emotion: null, before: null, trap: null, balanced: "", after: null };
const saved = (over = {}) => ({ type: "thought-record.saved", id: ID, day: DAY, ...EMPTY, situation: "Meeting ran late", ...over });
const remoteOf = (over = {}) => ({ id: ID, day: DAY, ...EMPTY, suggestion: null, version: 1, deleted: false, ...over });

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await tick();
};

function fakeStore(initial = [], outboxRows = []) {
  const rows = new Map(initial.map((r) => [r.id, r]));
  const outbox = new Map(outboxRows.map((r) => [r.id, r]));
  const meta = new Map();
  return {
    rows,
    outbox,
    meta,
    all: () => Promise.resolve([...rows.values()]),
    put: (r) => (rows.set(r.id, r), Promise.resolve()),
    outboxAll: () => Promise.resolve([...outbox.values()]),
    outboxPut: (r) => (outbox.set(r.id, r), Promise.resolve()),
    outboxDelete: (id) => (outbox.delete(id), Promise.resolve()),
    metaGet: (k) => Promise.resolve(meta.get(k)),
    metaPut: (k, v) => (meta.set(k, v), Promise.resolve()),
  };
}

const askUser = (userId) => (target) => Promise.resolve(target === "session" ? { userId, registrationOpen: false } : { error: "no-answerer" });

// The server as a fake: last write wins, a delete always wins, versions assigned here.
function fakeApi({ pull } = {}) {
  const server = new Map();
  const puts = [];
  const pulls = [];
  return {
    server,
    puts,
    pulls,
    put: async (row) => {
      puts.push(row);
      const held = server.get(row.id);
      if (held?.deleted) return held;
      const { baseVersion, ...rest } = row;
      const r = { ...rest, deleted: Boolean(row.deleted), version: held ? held.version + 1 : (baseVersion || 0) + 1 };
      server.set(row.id, r);
      return r;
    },
    pull: async (since) => {
      pulls.push(since);
      return pull ? pull(since) : { thoughtRecords: [], cursor: since };
    },
  };
}

function start(store, { api, ask } = {}) {
  const clock = new SimulatedClock();
  const actor = createActor(machine, { input: { store, api, ask }, clock });
  const changed = [];
  const deleted = [];
  actor.on("thought-record.changed", (e) => {
    assert.ok(changedSchema.validate({ thoughtRecord: e.thoughtRecord }).valid, JSON.stringify(e));
    changed.push(e.thoughtRecord);
  });
  actor.on("thought-record.deleted", (e) => deleted.push(e));
  actor.start();
  return { actor, changed, deleted, clock };
}

async function ready(actor) {
  await new Promise((resolve) => {
    if (actor.getSnapshot().matches("ready")) return resolve();
    const sub = actor.subscribe((snap) => {
      if (snap.matches("ready")) {
        sub.unsubscribe();
        resolve();
      }
    });
  });
  await flush();
}

const list = (actor, payload = { day: DAY }) =>
  new Promise((reply) => actor.send({ type: "list?", cid: "c", payload, reply })).then((r) => {
    assert.ok(listReply.validate(r).valid, JSON.stringify(r));
    return r.thoughtRecords;
  });

async function drain(clock) {
  clock.increment(SYNC_IDLE_MS);
  await flush();
}

// --- Signed out ------------------------------------------------------------------------

test("signed out: a new thought record is version 1, announced whole with when it was added, and listed with its day", async () => {
  const store = fakeStore();
  const api = fakeApi();
  const { actor, changed } = start(store, { api });
  await ready(actor);
  actor.send(saved({ emotion: ANXIOUS, before: 80 }));
  assert.equal(changed.length, 1);
  assert.deepEqual(changed[0], {
    id: ID,
    day: DAY,
    situation: "Meeting ran late",
    thought: "",
    emotion: ANXIOUS,
    before: 80,
    trap: null,
    balanced: "",
    after: null,
    suggestion: null,
    createdAt: "2016-07-30T23:54:10.259Z",
    version: 1,
    pending: false,
  });
  assert.equal((await list(actor)).length, 1);
  assert.deepEqual(await list(actor, { day: DAY2 }), [], "another day has its own list");
  assert.equal(store.rows.get(ID).version, 1, "cached");
  assert.equal(api.puts.length, 0, "signed out never calls the api");
});

test("list answers one day's thought records, or every day's, oldest first", async () => {
  const { actor } = start(fakeStore());
  await ready(actor);
  actor.send(saved({ id: ID2, situation: "Second" }));
  actor.send(saved({ id: ID, situation: "First" }));
  actor.send(saved({ id: ID3, day: DAY2, situation: "Yesterday" }));
  assert.deepEqual((await list(actor)).map((c) => c.situation), ["First", "Second"]);
  assert.deepEqual((await list(actor, {})).map((c) => c.situation), ["First", "Second", "Yesterday"]);
});

test("a new thought record with nothing written, picked, rated or chosen, or without a day, is not kept", async () => {
  const { actor, changed } = start(fakeStore());
  await ready(actor);
  actor.send(saved({ situation: "" }));
  actor.send(saved({ day: "today" }));
  actor.send(saved({ situation: " ", balanced: "\n\n" }));
  assert.equal(changed.length, 0, "only spaces and blank lines count as empty");
  actor.send(saved({ situation: "", before: 0 }));
  assert.equal(changed.length, 1, "a rating of 0 is something");
  actor.send(saved({ id: ID2, situation: "", trap: TRAP }));
  actor.send(saved({ id: ID3, situation: "", emotion: ANXIOUS }));
  assert.equal(changed.length, 3);
});

test("what cannot be read in a save counts as not picked, rated or chosen", async () => {
  const { actor, changed } = start(fakeStore());
  await ready(actor);
  actor.send(saved({ emotion: { word: "" }, before: 82, after: "high", trap: "mind reading" }));
  const r = changed.at(-1);
  assert.deepEqual([r.emotion, r.before, r.after, r.trap], [null, null, null, null]);
});

test("a save changes the parts, keeps the day, mints the next version, and the same parts are no change", async () => {
  const { actor, changed } = start(fakeStore());
  await ready(actor);
  actor.send(saved());
  actor.send(saved({ day: DAY2, thought: "I'm useless", trap: TRAP, balanced: "One meeting", after: 35 }));
  const last = changed.at(-1);
  assert.deepEqual([last.day, last.thought, last.trap, last.balanced, last.after, last.version], [DAY, "I'm useless", TRAP, "One meeting", 35, 2]);
  actor.send(saved({ thought: "I'm useless", trap: TRAP, balanced: "One meeting", after: 35 }));
  assert.equal(changed.length, 2);
});

test("a save that empties every part of a kept one removes it, and its tombstone keeps what it had", async () => {
  const store = fakeStore();
  const { actor, changed, deleted } = start(store);
  await ready(actor);
  actor.send(saved({ emotion: ANXIOUS, before: 80 }));
  actor.send(saved({ situation: "  " }));
  assert.equal(changed.length, 1, "no change is announced, only the deletion");
  assert.deepEqual(deleted, [{ type: "thought-record.deleted", id: ID, day: DAY }]);
  assert.deepEqual(await list(actor), []);
  const tomb = store.rows.get(ID);
  assert.deepEqual([tomb.deleted, tomb.situation, tomb.before, tomb.version], [true, "Meeting ran late", 80, 2]);
  actor.send(saved());
  assert.deepEqual(await list(actor), [], "a deleted id stays deleted");
});

test("a gesture or query that lands while the store loads waits for it", async () => {
  let release;
  const store = fakeStore();
  const all = store.all;
  const gate = new Promise((r) => (release = r));
  store.all = () => gate.then(() => all());
  const { actor, changed } = start(store);
  actor.send(saved());
  const answer = list(actor);
  release();
  await ready(actor);
  assert.equal(changed.length, 1);
  assert.equal((await answer).length, 1);
});

test("a store that rejects fails the fact, and the list is answered empty", async () => {
  const store = fakeStore();
  store.all = () => Promise.reject(new Error("no idb"));
  const { actor } = start(store);
  const answer = list(actor);
  await flush();
  assert.deepEqual(await answer, []);
  assert.deepEqual(await list(actor), []);
});

// --- Signed in -------------------------------------------------------------------------

test("signed in: a save is pending, waits out the idle window, then is acknowledged", async () => {
  const store = fakeStore();
  const api = fakeApi();
  const { actor, changed, clock } = start(store, { api, ask: askUser("u1") });
  await ready(actor);
  actor.send(saved());
  assert.equal(changed.at(-1).pending, true);
  assert.equal(store.outbox.get(ID).baseVersion, null);
  assert.equal(api.puts.length, 0, "not before the window");
  await drain(clock);
  assert.equal(api.puts.length, 1);
  assert.deepEqual(Object.keys(api.puts[0]).sort(), [
    "after",
    "balanced",
    "baseVersion",
    "before",
    "day",
    "emotion",
    "id",
    "situation",
    "suggestion",
    "thought",
    "trap",
  ]);
  assert.deepEqual([changed.at(-1).pending, changed.at(-1).version], [false, 1]);
  assert.equal(store.outbox.size, 0);
});

test("signed in: edits within the window coalesce into one write", async () => {
  const api = fakeApi();
  const { actor, clock } = start(fakeStore(), { api, ask: askUser("u1") });
  await ready(actor);
  actor.send(saved());
  actor.send(saved({ balanced: "Two" }));
  clock.increment(SYNC_IDLE_MS / 2);
  actor.send(saved({ balanced: "Three" }));
  clock.increment(SYNC_IDLE_MS / 2);
  await flush();
  assert.equal(api.puts.length, 0, "the window restarted");
  await drain(clock);
  assert.equal(api.puts.length, 1);
  assert.deepEqual([api.puts[0].balanced, api.puts[0].baseVersion], ["Three", null]);
});

test("signed in: emptying every part is sent as a delete and drains", async () => {
  const store = fakeStore();
  const api = fakeApi();
  const { actor, clock, deleted } = start(store, { api, ask: askUser("u1") });
  await ready(actor);
  actor.send(saved());
  await drain(clock);
  actor.send(saved({ situation: "" }));
  assert.equal(deleted.length, 1);
  await drain(clock);
  assert.deepEqual([api.puts[1].deleted, api.puts[1].baseVersion], [true, 1]);
  assert.equal(store.outbox.size, 0);
  assert.equal(api.server.get(ID).deleted, true);
});

test("signed in but offline: the row stays and is sent at the next focus", async () => {
  const store = fakeStore();
  const api = fakeApi();
  const put = api.put;
  let offline = true;
  api.put = (row) => (offline ? Promise.reject(new Error("offline")) : put(row));
  const { actor, changed, clock } = start(store, { api, ask: askUser("u1") });
  await ready(actor);
  actor.send(saved());
  await drain(clock);
  assert.equal(store.outbox.size, 1);
  offline = false;
  actor.send({ type: "_sync", pull: true });
  await flush();
  assert.equal(store.outbox.size, 0);
  assert.equal(changed.at(-1).pending, false);
});

test("signed in: a 401 drops the session", async () => {
  const store = fakeStore();
  const api = { put: async () => ({ error: "unauthorized" }), pull: async (since) => ({ thoughtRecords: [], cursor: since }) };
  const { actor, clock } = start(store, { api, ask: askUser("u1") });
  await ready(actor);
  actor.send(saved());
  await drain(clock);
  assert.equal(store.meta.get("userId"), null);
  assert.equal(store.outbox.size, 1, "the change waits for the next sign-in");
});

test("signed in: a pull adopts newer records, announces them and advances the cursor", async () => {
  const store = fakeStore();
  const remote = remoteOf({ situation: "From the phone", before: 60, version: 4 });
  const api = fakeApi({ pull: () => ({ thoughtRecords: [remote], cursor: 7 }) });
  const { actor, changed } = start(store, { api, ask: askUser("u1") });
  await ready(actor);
  assert.deepEqual(api.pulls, [0]);
  const last = changed.at(-1);
  assert.deepEqual([last.situation, last.before, last.version, last.pending], ["From the phone", 60, 4, false]);
  assert.equal(store.meta.get("cursor"), 7);
});

test("a pulled tombstone takes away a thought record this tab was showing", async () => {
  const held = remoteOf({ situation: "Kept" });
  const api = fakeApi({ pull: () => ({ thoughtRecords: [{ ...held, version: 2, deleted: true }], cursor: 3 }) });
  const { actor, deleted } = start(fakeStore([held]), { api, ask: askUser("u1") });
  await ready(actor);
  assert.deepEqual(deleted, [{ type: "thought-record.deleted", id: ID, day: DAY }]);
  assert.deepEqual(await list(actor), []);
});

test("a write onto a tombstone on the server adopts the delete", async () => {
  const api = fakeApi();
  const { actor, clock, deleted } = start(fakeStore(), { api, ask: askUser("u1") });
  await ready(actor);
  api.server.set(ID, remoteOf({ situation: "Gone", version: 3, deleted: true }));
  actor.send(saved());
  await drain(clock);
  assert.equal(deleted.length, 1);
  assert.deepEqual(await list(actor), []);
});

test("sign-in uploads what was made signed out, with its history, tombstones included", async () => {
  const store = fakeStore();
  const api = fakeApi();
  const { actor, changed } = start(store, { api });
  await ready(actor);
  actor.send(saved());
  actor.send(saved({ before: 70 }));
  actor.send(saved({ id: ID2, situation: "Gone" }));
  actor.send(saved({ id: ID2, situation: "" }));
  actor.send({ type: "session.changed", userId: "u1" });
  await flush();
  assert.deepEqual(
    api.puts.map((p) => [p.id, p.baseVersion, Boolean(p.deleted)]),
    [
      [ID, 2, false],
      [ID2, 2, true],
    ],
  );
  assert.equal(api.server.get(ID).version, 3, "the server continues from the version minted signed out");
  assert.equal(changed.at(-1).version, 3);
  assert.equal(store.outbox.size, 0);
  assert.equal(store.meta.get("userId"), "u1");
});
