import { test } from "node:test";
import assert from "node:assert/strict";

// The kit (10): thought-record-cards with thought-records, real machines on the real bus.
// The user's gestures are sent to the view's actor the way its view forwards them, a pick
// as the emotion picker announces it, and the store is faked; `undo` is not wired, so a
// step is undone by sending the fact what `undo` sends it.
assert.ok(process.env.UNBLENT_KIT, "UNBLENT_KIT must be set (checks/check.py sets it)");
const { wire, until } = await import(process.env.UNBLENT_KIT);

const NOW = new Date(2026, 9, 14, 9, 30).getTime();
const DAY = "2026-10-14";
const ID = "01ARZ3NDEKTSV4RRFFQ69G5CP1";
const FULL = { situation: "Moved the 1:1", thought: "She is unhappy", emotion: null, before: null, trap: null, suggestion: null, balanced: "", after: null };

const memory = (rows) => {
  const held = new Map(rows.map((r) => [r.id, r]));
  return {
    held,
    all: async () => [...held.values()],
    put: async (r) => void held.set(r.id, r),
    outboxAll: async () => [],
    outboxPut: async () => {},
    outboxDelete: async () => {},
    metaGet: async () => undefined,
    metaPut: async () => {},
  };
};

test("a feeling picked is a step of its own after the typing, and Delete's Undo brings everything back", async () => {
  const store = memory([{ id: ID, day: DAY, ...FULL, createdAt: "2026-10-14T07:00:00.000Z", version: 1 }]);
  const { actors, records, unwire } = await wire(["thought-records", "thought-record-cards"], {
    "thought-records": { store },
    "thought-record-cards": { mint: () => ID, now: () => NOW, throttleMs: 5 },
  });
  try {
    const cards = actors["thought-record-cards"];
    const shown = () => cards.getSnapshot().context.thoughtRecords;
    await until(() => shown().length === 1);
    // The bus holds what supersedes the list until a macrotask after its reply (4.2).
    await new Promise((r) => setTimeout(r, 0));
    cards.send({ type: "_open", id: ID });
    cards.send({ type: "_edit", id: ID, field: "balanced", value: "She moved others too" });
    cards.send({ type: "emotion.picked", for: `tr-${ID}-before`, emotion: "Anxious", energy: 0.6, pleasantness: -0.6, intensity: 80, mapped: true });
    await until(() => shown()[0]?.before === 80);
    const steps = () => records.filter((r) => r.kind === "event" && r.name === "step.recorded").map((r) => r.payload);
    assert.equal(steps().length, 2, "the typing and the pick are two steps");

    cards.send({ type: "_delete", id: ID });
    assert.deepEqual(shown(), []);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(store.held.get(ID).deleted, true, "the throttle's end does not save it back");
    const removal = steps().at(-1);
    assert.equal(removal.notice, true);

    actors["thought-records"].send({ type: "step.undone", id: removal.id, owner: "thought-records", payload: removal.undo });
    await until(() => shown().length === 1);
    const { balanced, emotion, before } = shown()[0];
    assert.deepEqual({ balanced, word: emotion?.word, before }, { balanced: "She moved others too", word: "Anxious", before: 80 });
  } finally {
    unwire();
  }
});
