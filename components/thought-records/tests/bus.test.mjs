import { test } from "node:test";
import assert from "node:assert/strict";

// The kit (10): thought-records, real, on the real bus with its real schemas. A stand-in
// mounted with thought-record-cards' own event schema saves and asks the way that view
// does, so each step is sent by hand.
assert.ok(process.env.UNBLENT_KIT, "UNBLENT_KIT must be set (checks/check.py sets it)");
const { wire, until } = await import(process.env.UNBLENT_KIT);
const { mount, unmount, ask } = await import("bus");
const { setup, emit } = await import("xstate");
const { readFileSync } = await import("node:fs");

const DAY = "2026-10-14";
const ID = "01ARZ3NDEKTSV4RRFFQ69G5CP1";

const memory = () => {
  const rows = new Map();
  return {
    rows,
    all: async () => [...rows.values()],
    put: async (r) => void rows.set(r.id, r),
    outboxAll: async () => [],
    outboxPut: async () => {},
    outboxDelete: async () => {},
    metaGet: async () => undefined,
    metaPut: async () => {},
  };
};

const cardsSchema = (name) => JSON.parse(readFileSync(new URL(`../../thought-record-cards/events/${name}.json`, import.meta.url)));

function standIn(heard) {
  const machine = setup({}).createMachine({
    id: "test-cards",
    meta: { kind: "view", emits: ["thought-record.saved"], asks: ["thought-records: list"], attributes: [] },
    on: {
      go: { actions: emit(({ event }) => event.body) },
      "thought-record.changed": { actions: ({ event }) => heard.push(event) },
      "thought-record.deleted": { actions: ({ event }) => heard.push(event) },
    },
  });
  const actor = mount(machine, {
    events: { "thought-record.saved": cardsSchema("thought-record.saved") },
  });
  return { actor, list: (payload) => ask(machine, "thought-records", "list", payload) };
}

test("the view's saves reach thought-records, and its list answers what was saved", async () => {
  const store = memory();
  const { actors, unwire } = await wire(["thought-records"], { "thought-records": { store } });
  const heard = [];
  const cards = standIn(heard);
  try {
    await until(() => actors["thought-records"].getSnapshot().matches("ready"));
    const empty = { situation: "", thought: "", emotion: null, before: null, trap: null, balanced: "", after: null };
    const body = {
      type: "thought-record.saved",
      id: ID,
      day: DAY,
      ...empty,
      situation: "Meeting ran late",
      emotion: { word: "Anxious", energy: 0.6, pleasantness: -0.7, mapped: true },
      before: 80,
      finished: ["situation"],
    };
    cards.actor.send({ type: "go", body });
    await until(() => heard.length === 1);
    assert.deepEqual([heard[0].thoughtRecord.emotion.word, heard[0].thoughtRecord.before], ["Anxious", 80]);
    const reply = await cards.list({ day: DAY });
    assert.deepEqual(reply.thoughtRecords.map((c) => c.id), [ID]);
    assert.equal((await cards.list({})).thoughtRecords.length, 1);

    cards.actor.send({ type: "go", body: { type: "thought-record.saved", id: ID, day: DAY, ...empty } });
    await until(() => heard.at(-1).type === "thought-record.deleted");
    assert.equal(store.rows.get(ID).deleted, true);
  } finally {
    unmount(cards.actor);
    unwire();
  }
});
