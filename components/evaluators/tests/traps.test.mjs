import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createActor } from "xstate";
import { Validator } from "@cfworker/json-schema";
import { machine, EISENHOWER, PROMPT, TRAPS, TRAP_QUESTION, NO_TRAP } from "../machine.js";

// The built-in Thinking traps evaluator, decided in the actor (3.2): driven with a fake store
// and a fake ask for session and flags.
const JOURNAL = "00000000000000000000000JRN";
const ID = "01ARZ3NDEKTSV4RRFFQ69G5EV1";

const schema = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const changedSchema = new Validator(schema("../events/evaluator.changed.json"), "2020-12");
const listReply = new Validator(schema("../queries/list.json").reply, "2020-12");

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await tick();
};

function fakeStore(initial = []) {
  const rows = new Map(initial.map((r) => [r.id, r]));
  return {
    rows,
    all: () => Promise.resolve([...rows.values()]),
    put: (r) => (rows.set(r.id, r), Promise.resolve()),
    outboxAll: () => Promise.resolve([]),
    outboxPut: () => Promise.resolve(),
    outboxDelete: () => Promise.resolve(),
    metaGet: () => Promise.resolve(undefined),
    metaPut: () => Promise.resolve(),
  };
}

// `flags` answers with the hidden features given, or, with null, is not on the page.
const askWith = (hidden) => (target) => {
  if (target === "flags") return Promise.resolve(hidden ? { off: [], hidden } : { error: "no-answerer" });
  if (target === "values") return Promise.resolve({ error: "no-answerer" });
  return Promise.resolve({ userId: null, registrationOpen: false });
};

function start({ hidden = [], rows = [], tryPage = null } = {}) {
  const store = fakeStore(rows);
  const actor = createActor(machine, { input: { store, ask: askWith(hidden), tryPage, now: () => "2026-11-12T10:00:00.000Z" } });
  const changed = [];
  const deleted = [];
  const steps = [];
  actor.on("evaluator.changed", (e) => {
    assert.ok(changedSchema.validate({ evaluator: e.evaluator }).valid, JSON.stringify(e));
    changed.push(e.evaluator);
  });
  actor.on("evaluator.deleted", (e) => deleted.push(e));
  actor.on("step.recorded", (e) => steps.push(e));
  actor.start();
  return { actor, store, changed, deleted, steps };
}

const list = (actor, payload = {}) =>
  new Promise((reply) => actor.send({ type: "list?", cid: "c", payload, reply })).then((r) => {
    assert.ok(listReply.validate(r).valid, JSON.stringify(r));
    return r.evaluators;
  });
const traps = async (actor, payload) => (await list(actor, payload)).find((e) => e.id === TRAPS);

// The Mac's bundled row from before it was built in, British spelling and switched off.
const bundled = (extra = {}) => ({
  id: TRAPS,
  book: JOURNAL,
  name: "Thinking traps",
  description: "Mine",
  on: false,
  questions: [
    {
      id: TRAP_QUESTION,
      on: true,
      kind: "pick",
      text: "Which trap?",
      yes: "",
      no: "",
      options: [
        { id: "01M6F0VJ1DEGR3K8GJ98ZQNJKN", name: "Catastrophising", description: "", icon: "brain" },
        { id: NO_TRAP, name: "No trap", description: "", icon: "check" },
      ],
    },
  ],
  version: 3,
  position: null,
  ...extra,
});

test("Thinking traps is built in with its fixed ids and American wording, last of the built-in ones", async () => {
  const { actor, store } = start({
    rows: [{ id: ID, book: JOURNAL, name: "Mine", on: true, questions: [], version: 1 }],
  });
  await flush();
  const all = await list(actor, { book: JOURNAL });
  assert.deepEqual(all.map((e) => e.id), [ID, EISENHOWER, PROMPT, TRAPS]);
  const e = all[3];
  assert.equal(e.name, "Thinking traps");
  assert.equal(e.on, true);
  assert.deepEqual(e.questions.map((q) => [q.id, q.kind, q.on, "expect" in q]), [[TRAP_QUESTION, "pick", true, false]]);
  assert.deepEqual(
    e.questions[0].options.map((o) => o.name),
    [
      "All-or-nothing thinking",
      "Overgeneralization",
      "Mental filter",
      "Disqualifying the positive",
      "Jumping to conclusions",
      "Magnification or minimization",
      "Emotional reasoning",
      "Should statements",
      "Labeling",
      "Personalization and blame",
      "No trap",
    ],
  );
  assert.deepEqual(e.questions[0].options.at(-1).id, NO_TRAP);
  assert.deepEqual(new Set(e.questions[0].options.map((o) => o.icon)), new Set(["brain", "check"]));
  assert.equal(await traps(actor, { book: "01ARZ3NDEKTSV4RRFFQ69G5BK1" }), undefined, "not with another book");
  assert.ok(!store.rows.has(TRAPS), "nothing stored until the user changes it");
});

test("Thinking traps is listed only while flags reports Thought Record shown (3.1)", async () => {
  for (const [hidden, tryPage] of [[null, null], [["thought-records"], null], [[], "evaluators"]]) {
    const { actor } = start({ hidden, tryPage });
    await flush();
    assert.equal(await traps(actor), undefined, JSON.stringify({ hidden, tryPage }));
  }
  const { actor, changed, deleted } = start({ hidden: ["thought-records"] });
  await flush();
  actor.send({ type: "flags.changed", off: [], hidden: [] });
  await flush();
  assert.ok(changed.some((e) => e.id === TRAPS), "announced when shown");
  assert.ok(await traps(actor));
  actor.send({ type: "flags.changed", off: [], hidden: ["thought-records"] });
  await flush();
  assert.deepEqual(deleted, [{ type: "evaluator.deleted", id: TRAPS, book: JOURNAL }], "it leaves the lists");
  assert.equal(await traps(actor), undefined);
});

test("a Mac's bundled Thinking traps row wins, once, and stays listed while the feature is hidden", async () => {
  for (const hidden of [[], ["thought-records"]]) {
    const { actor, deleted } = start({ hidden, rows: [bundled()] });
    await flush();
    const all = await list(actor);
    assert.equal(all.filter((e) => e.id === TRAPS).length, 1, "one, not two");
    const e = all.find((x) => x.id === TRAPS);
    assert.equal(e.on, false, "its own switch");
    assert.deepEqual(e.questions[0].options.map((o) => o.name), ["Catastrophising", "No trap"], "its own wording");
    actor.send({ type: "flags.changed", off: [], hidden: ["thought-records"] });
    await flush();
    assert.deepEqual(deleted, [], "hiding the feature does not take a stored row away");
  }
  const { actor } = start({ rows: [bundled()], tryPage: "evaluators" });
  await flush();
  assert.equal(await traps(actor), undefined, "never on a try page");
});

test("Thinking traps can be reworded, but never deleted or made a starter", async () => {
  const { actor, store, steps } = start();
  await flush();
  const was = await traps(actor);
  actor.send({ type: "evaluator.discarded", id: TRAPS });
  actor.send({ type: "starter.ticked", evaluator: TRAPS, page: "evaluators", on: true });
  await flush();
  assert.equal(steps.length, 0, "a delete and a tick are ignored");
  const questions = was.questions.map((q) => ({ ...q, text: "Which trap?" }));
  actor.send({ type: "evaluator.saved", id: TRAPS, book: JOURNAL, name: was.name, description: was.description, questions, left: true });
  await flush();
  assert.equal((await traps(actor)).questions[0].text, "Which trap?");
  assert.deepEqual(store.rows.get(TRAPS)?.questions.map((q) => q.id), [TRAP_QUESTION], "stored as an ordinary row, whole");
  actor.send({ type: "step.undone", id: steps[0].id, owner: "evaluators", payload: steps[0].undo });
  await flush();
  assert.deepEqual((await traps(actor)).questions, was.questions, "Undo brings back the built-in wording");
});

test("a change to Thinking traps on a Mac that deleted the bundled row brings it back", async () => {
  const { actor, store } = start({ rows: [bundled({ deleted: true })] });
  await flush();
  const was = await traps(actor);
  assert.equal(was.questions[0].options.length, 11, "the built-in wording while only a tombstone is stored");
  actor.send({ type: "evaluator.saved", id: TRAPS, book: JOURNAL, name: "Traps", description: was.description, questions: was.questions, left: true });
  await flush();
  assert.equal((await traps(actor)).name, "Traps");
  assert.equal(store.rows.get(TRAPS)?.deleted ?? false, false);
});

test("the Mac's bundled Thinking traps has the built-in wording, so both name the traps alike", async () => {
  const bundle = JSON.parse(readFileSync(new URL("../../../mac/checks/evaluators.json", import.meta.url)));
  const rows = Array.isArray(bundle) ? bundle : bundle.evaluators;
  const words = (e) => ({
    name: e.name,
    description: e.description,
    questions: e.questions.map((q) => ({ id: q.id, text: q.text, options: q.options.map(({ id, name, description, icon }) => ({ id, name, description, icon })) })),
  });
  const { actor } = start();
  await flush();
  assert.deepEqual(words(rows.find((r) => r.id === TRAPS)), words(await traps(actor)));
});
