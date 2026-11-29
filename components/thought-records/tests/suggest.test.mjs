import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createActor } from "xstate";
import { Validator } from "@cfworker/json-schema";
import { machine } from "../machine.js";

// How thought-records suggests a thinking trap for a thought the user has chosen none for:
// it asks the built-in Thinking traps evaluator's one pick question through a faked
// `llm: decide`, found by its fixed ids, and writes the suggestion without making a step.

const DAY = "2026-10-14";
const ID = "01ARZ3NDEKTSV4RRFFQ69G5CP1";
const ID2 = "01ARZ3NDEKTSV4RRFFQ69G5CP2";
const TRAPS = "01M6F0VJ1HT7PJE6NV8MBA7NJF";
const QUESTION = "01M6F0VJ1JRXDB4YJK2Z78V2AW";
const MIND = "01M6F0VJ1BAWPA1K3D771AQ3EJ";
const LABEL = "01M6F0VJ1F46R9Z1PBTNCK806B";
const NO_TRAP = "01M6F0VJ1GF21DNPXG5MWNFB9H";
const JOURNAL = "00000000000000000000000JRN";

const evaluator = (question = {}, over = {}) => ({
  id: TRAPS,
  book: JOURNAL,
  name: "Thinking traps",
  on: false,
  version: 1,
  pending: false,
  removing: false,
  questions: [
    {
      id: QUESTION,
      kind: "pick",
      text: "Which thinking trap, if any, does this thought fall into?",
      yes: "",
      no: "",
      options: [
        { id: MIND, name: "Jumping to conclusions", description: "Assumes to know what others think." },
        { id: LABEL, name: "Labeling", description: "" },
        { id: NO_TRAP, name: "No trap", description: "A plain fact." },
      ],
      ...question,
    },
  ],
  ...over,
});

const changedSchema = new Validator(JSON.parse(readFileSync(new URL("../events/thought-record.changed.json", import.meta.url))), "2020-12");
const decideSchema = new Validator(JSON.parse(readFileSync(new URL("../../llm/queries/decide.json", import.meta.url))).payload, "2020-12");

const flush = async (n = 10) => {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
};

function fakeStore() {
  const rows = new Map();
  return {
    rows,
    all: () => Promise.resolve([...rows.values()]),
    put: (r) => (rows.set(r.id, structuredClone(r)), Promise.resolve()),
    outboxAll: () => Promise.resolve([]),
    outboxPut: () => Promise.resolve(),
    outboxDelete: () => Promise.resolve(),
    metaGet: () => Promise.resolve(undefined),
    metaPut: () => Promise.resolve(),
  };
}

const picked = (choice, p, probabilities) => () => ({
  answers: [{ id: QUESTION, p, choice, ...(probabilities ? { probabilities } : {}), confidence: 0.5 }],
  inputTokens: 10,
  ms: 5,
});

// `answer(payload)` stands in for llm: decide: by default Jumping to conclusions at 0.9.
async function start({ store = fakeStore(), listed = evaluator(), answer = picked(MIND, 0.9), today = DAY } = {}) {
  const asked = [];
  const ask = async (target, name, payload) => {
    if (target === "session") return { userId: null };
    if (target === "journal") return { today };
    if (target === "evaluators") return { evaluators: listed ? [listed] : [] };
    if (target === "llm" && name === "decide") {
      assert.ok(decideSchema.validate(payload).valid, JSON.stringify(payload));
      asked.push(payload);
      return answer(payload);
    }
    return { error: "no-answerer" };
  };
  let minted = 0;
  const actor = createActor(machine, { input: { store, ask, mint: () => `01ARZ3NDEKTSV4RRFFQ69G${String(++minted).padStart(4, "0")}` } });
  const steps = [];
  const settled = [];
  actor.on("step.recorded", (e) => steps.push(e));
  actor.on("step.settled", (e) => settled.push(e));
  actor.on("thought-record.changed", (e) => assert.ok(changedSchema.validate({ thoughtRecord: e.thoughtRecord }).valid, JSON.stringify(e)));
  actor.start();
  await flush();
  const save = (over = {}) =>
    actor.send({
      type: "thought-record.saved",
      id: ID,
      day: DAY,
      situation: "Meeting ran late",
      thought: "They think I'm useless",
      emotion: null,
      before: null,
      trap: null,
      balanced: "",
      after: null,
      finished: ["thought"],
      ...over,
    });
  const held = async (id = ID, day = DAY) =>
    (await new Promise((reply) => actor.send({ type: "list?", cid: "c", payload: { day }, reply }))).thoughtRecords.find((r) => r.id === id);
  return { actor, asked, steps, settled, save, held, store };
}

test("a finished thought is asked about once, with the one pick question and the thought as the state", async () => {
  const s = await start();
  s.save();
  await flush();
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.asked[0], {
    state: { thought: "They think I'm useless" },
    questions: [
      {
        id: QUESTION,
        instructions: "Which thinking trap, if any, does this thought fall into?",
        kind: "pick",
        options: [
          { id: MIND, name: "Jumping to conclusions", description: "Assumes to know what others think." },
          { id: LABEL, name: "Labeling" },
          { id: NO_TRAP, name: "No trap", description: "A plain fact." },
        ],
      },
    ],
  });
  assert.deepEqual((await s.held()).suggestion, { option: MIND, sure: true });
  s.save({ before: 80 });
  await flush();
  assert.equal(s.asked.length, 1, "a thought with a suggestion is not asked again");
  assert.deepEqual((await s.held()).suggestion, { option: MIND, sure: true }, "a save keeps it while the thought stays");
});

test("a thought still being typed is not asked about until its box is left", async () => {
  const s = await start();
  s.save({ thought: "They think", finished: [] });
  s.save({ thought: "They think I'm", finished: ["situation"] });
  await flush();
  assert.equal(s.asked.length, 0);
  s.save({ thought: "They think I'm useless", finished: ["thought"] });
  await flush();
  assert.deepEqual(s.asked.map((p) => p.state.thought), ["They think I'm useless"]);
  const empty = await start();
  empty.save({ thought: "  " });
  await flush();
  assert.equal(empty.asked.length, 0, "an empty thought is not asked about");
});

test("the most likely option is the suggestion, sure from 75%, Not sure below", async () => {
  const cases = [
    [picked(LABEL, 0.75), { option: LABEL, sure: true }],
    [picked(NO_TRAP, 0.74), { option: NO_TRAP, sure: false }],
    [picked(MIND, 0.4, [{ id: MIND, p: 0.4 }, { id: LABEL, p: 0.45 }, { id: NO_TRAP, p: 0.15 }]), { option: LABEL, sure: false }],
  ];
  for (const [answer, suggestion] of cases) {
    const s = await start({ answer });
    s.save();
    await flush();
    assert.deepEqual((await s.held()).suggestion, suggestion);
    s.actor.stop();
  }
});

test("writing a suggestion is not a step, and Undo still applies after it and keeps it", async () => {
  const s = await start();
  s.save();
  await flush();
  assert.equal(s.steps.length, 1, "only the user's save is a step");
  s.save({ before: 80 });
  await flush();
  assert.equal(s.steps.length, 2);
  s.actor.send({ type: "step.undone", id: s.steps[1].id, owner: "thought-records", payload: s.steps[1].undo });
  assert.equal(s.settled.at(-1).outcome, "applied");
  const r = await s.held();
  assert.deepEqual([r.before, r.suggestion], [null, { option: MIND, sure: true }]);
});

test("a new thought drops the suggestion, and it is asked again", async () => {
  const s = await start();
  s.save();
  await flush();
  s.save({ thought: "Everyone thinks I'm useless", finished: [] });
  assert.equal((await s.held()).suggestion, null);
  s.save({ thought: "Everyone thinks I'm useless" });
  await flush();
  assert.deepEqual(s.asked.map((p) => p.state.thought), ["They think I'm useless", "Everyone thinks I'm useless"]);
});

test("a chosen trap is final: its thought is never asked about", async () => {
  const s = await start();
  s.save({ trap: LABEL });
  await flush();
  assert.equal(s.asked.length, 0);
  assert.equal((await s.held()).suggestion, null);
});

test("an answer for a thought since changed, or once a trap is chosen, is dropped", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const s = await start({ answer: () => gate.then(picked(MIND, 0.9)) });
  s.save();
  await flush();
  s.save({ trap: LABEL });
  release();
  await flush();
  assert.deepEqual([(await s.held()).trap, (await s.held()).suggestion], [LABEL, null]);
});

test("an error leaves the thought without a suggestion, asked again only at the next load", async () => {
  const store = fakeStore();
  const s = await start({ store, answer: () => ({ error: "no-key" }) });
  s.save();
  await flush();
  s.save({ before: 80 });
  await flush();
  assert.equal(s.asked.length, 1);
  assert.equal((await s.held()).suggestion, null);
  s.actor.stop();
  const again = await start({ store });
  await flush();
  assert.equal(again.asked.length, 1, "the next load asks again");
  assert.deepEqual((await again.held()).suggestion, { option: MIND, sure: true });
});

test("a question switched off, emptied or no longer a pick question is not asked; the evaluator's own switch is not read", async () => {
  for (const question of [{ on: false }, { text: " " }, { kind: "yesno" }, { options: [{ id: MIND, name: "Jumping to conclusions", description: "" }] }]) {
    const s = await start({ listed: evaluator(question) });
    s.save();
    await flush();
    assert.deepEqual(s.asked, [], JSON.stringify(question));
    s.actor.stop();
  }
  const off = await start({ listed: evaluator({}, { on: false }) });
  off.save();
  await flush();
  assert.equal(off.asked.length, 1, "asked with the evaluator's own switch off, as a Mac's bundled copy has it");
});

test("nothing is asked while the evaluator is not listed; it is once it is announced, and not after it goes", async () => {
  const s = await start({ listed: null });
  s.save();
  await flush();
  assert.deepEqual(s.asked, []);
  s.actor.send({ type: "evaluator.changed", evaluator: evaluator() });
  await flush();
  assert.equal(s.asked.length, 1);
  s.actor.send({ type: "evaluator.deleted", id: TRAPS, book: JOURNAL });
  s.save({ id: ID2, thought: "I'll fail" });
  await flush();
  assert.equal(s.asked.length, 1);
});

test("an earlier day's thought records are not asked about", async () => {
  const s = await start({ today: "2026-10-15" });
  s.save();
  await flush();
  assert.equal(s.asked.length, 0);
  s.save({ id: ID2, day: "2026-10-15" });
  await flush();
  assert.equal(s.asked.length, 1);
  assert.equal((await s.held(ID2, "2026-10-15")).suggestion.option, MIND);
});
