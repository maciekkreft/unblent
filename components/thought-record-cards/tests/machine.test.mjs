import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createActor, SimulatedClock } from "xstate";
import { Validator } from "@cfworker/json-schema";
import {
  machine,
  dateOf,
  writable,
  rowAction,
  rowTarget,
  chipMove,
  boxEdge,
  trapField,
  trapOptions,
  cardOf,
  pickerId,
  TRAPS,
  TRAP_QUESTION,
} from "../machine.js";

const json = (name) => JSON.parse(readFileSync(new URL(`../events/${name}.json`, import.meta.url), "utf8"));
const SCHEMAS = { "thought-record.saved": json("thought-record.saved") };
const recorded = [];

const NOW = new Date(2026, 9, 14, 9, 30).getTime();
const TODAY = "2026-10-14";
const EARLIER = "2026-10-12";
const A = "01K6TEST000000000000000TR1";
const B = "01K6TEST000000000000000TR2";

const MIND = "01M6F0VJ1BAWPA1K3D771AQ3EJ";
const LABEL = "01M6F0VJ1F46R9Z1PBTNCK806B";
const NONE = "01M6F0VJ1GF21DNPXG5MWNFB9H";
const EVALUATORS = [
  {
    id: TRAPS,
    name: "Thinking traps",
    questions: [
      {
        id: TRAP_QUESTION,
        kind: "pick",
        options: [
          { id: MIND, name: "Jumping to conclusions", description: "Assumes to know what other people think." },
          { id: LABEL, name: "Labeling", description: "Sums someone up in one harsh word." },
          { id: NONE, name: "No trap", description: "Falls into none." },
        ],
      },
    ],
  },
];

const ANXIOUS = { word: "Anxious", energy: 0.6, pleasantness: -0.6, mapped: true };

const tr = (id, day, parts = {}, rest = {}) => ({
  id,
  day,
  situation: "",
  thought: "",
  emotion: null,
  before: null,
  trap: null,
  suggestion: null,
  balanced: "",
  after: null,
  ...parts,
  createdAt: "2026-10-14T07:30:00.000Z",
  version: 1,
  pending: false,
  ...rest,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

// `days` maps a date to the thought records the fact answers for it; `vimKeys` is the
// settings fact's answer, or none when the page holds no settings; `evaluators` the
// evaluators fact's list, left out when the page holds none.
async function start(days = {}, { vimKeys, evaluators = EVALUATORS, unfolded, send, pushRegister } = {}) {
  let n = 0;
  const asked = [];
  const clock = new SimulatedClock();
  const actor = createActor(machine, {
    clock,
    input: {
      ask: (target, name, payload) => {
        if (target === "settings") return Promise.resolve(vimKeys == null ? { error: "no-answerer" } : { vimKeys });
        if (target === "evaluators") return Promise.resolve(evaluators ? { evaluators } : { error: "no-answerer" });
        asked.push({ target, name, payload });
        if (days === null) return Promise.resolve({ error: "unavailable" });
        return Promise.resolve({ thoughtRecords: days[payload.day] ?? [] });
      },
      send,
      pushRegister,
      mint: () => `01K6TEST000000000000000M${String(++n).padStart(2, "0")}`,
      now: () => NOW,
      throttleMs: 400,
      ...(unfolded ? { unfolded } : {}),
    },
  });
  const emitted = [];
  for (const name of Object.keys(SCHEMAS))
    actor.on(name, (e) => {
      emitted.push(e);
      recorded.push(e);
    });
  actor.start();
  await flush();
  return { actor, clock, emitted, asked, ctx: () => actor.getSnapshot().context, state: () => actor.getSnapshot().value };
}

const strip = ({ type, ...rest }) => rest;

// Every emit of the suite matches its schema.
after(() => {
  for (const { type, ...rest } of recorded) assert.ok(new Validator(SCHEMAS[type], "2020-12").validate(rest).valid, JSON.stringify({ type, ...rest }));
});

test("it shows today until the journal page says which day it shows, then follows day.shown", async () => {
  assert.equal(dateOf(NOW), TODAY);
  const { actor, asked, ctx } = await start({ [TODAY]: [tr(A, TODAY, { situation: "Dinner" })], [EARLIER]: [tr(B, EARLIER)] });
  assert.deepEqual(asked.at(-1), { target: "thought-records", name: "list", payload: { day: TODAY } });
  assert.deepEqual(ctx().thoughtRecords.map((r) => r.id), [A]);
  actor.send({ type: "day.shown", day: TODAY });
  await flush();
  assert.equal(asked.length, 1, "the same day is not asked again");
  actor.send({ type: "day.shown", day: EARLIER });
  await flush();
  assert.deepEqual(asked.at(-1).payload, { day: EARLIER });
  assert.deepEqual(ctx().thoughtRecords.map((r) => r.id), [B]);
});

test("an add during the load opens once the day is in; one after a failed load gives the keyboard back", async () => {
  let answerNow;
  const actor = createActor(machine, {
    input: {
      ask: (target) => (target === "thought-records" ? new Promise((r) => (answerNow = r)) : Promise.resolve({ error: "no-answerer" })),
      mint: () => A,
      now: () => NOW,
    },
  });
  actor.start();
  await flush();
  actor.send({ type: "add" });
  assert.deepEqual(actor.getSnapshot().context.drafts, []);
  answerNow({ thoughtRecords: [] });
  await flush();
  assert.deepEqual(actor.getSnapshot().context.drafts.map((d) => d.id), [A]);
  assert.equal(actor.getSnapshot().context.landing, 1, "the view gives the new sheet the keyboard");

  const sent = [];
  const failed = await start(null, { send: (target, name) => sent.push(`${target}: ${name}`) });
  assert.equal(failed.state(), "failed");
  failed.actor.send({ type: "add" });
  assert.deepEqual(sent, ["sheet-picker: focus"]);
});

test("changes follow the shown day, a stale version is ignored, and a deleted one goes", async () => {
  const { actor, ctx } = await start({ [TODAY]: [tr(A, TODAY, { situation: "One" }, { version: 2 })] });
  actor.send({ type: "thought-record.changed", thoughtRecord: tr(A, TODAY, { situation: "Old" }, { version: 1 }) });
  assert.equal(ctx().thoughtRecords[0].situation, "One");
  actor.send({ type: "thought-record.changed", thoughtRecord: tr(B, EARLIER, { situation: "Else" }) });
  assert.equal(ctx().thoughtRecords.length, 1, "another day's change passes by");
  actor.send({ type: "thought-record.changed", thoughtRecord: tr(B, TODAY, { situation: "Two" }) });
  assert.deepEqual(ctx().thoughtRecords.map((r) => r.id), [A, B]);
  actor.send({ type: "thought-record.deleted", id: A, day: TODAY });
  assert.deepEqual(ctx().thoughtRecords.map((r) => r.id), [B]);
});

test("typing saves at a throttle; a box losing focus saves it finished, also when the throttle saved it already", async () => {
  const { actor, clock, emitted } = await start();
  actor.send({ type: "_add" });
  const id = actor.getSnapshot().context.drafts[0].id;
  actor.send({ type: "_edit", id, field: "thought", value: "She is" });
  actor.send({ type: "_edit", id, field: "thought", value: "She is unhappy" });
  assert.equal(emitted.length, 0);
  clock.increment(400);
  assert.equal(emitted.length, 1);
  assert.deepEqual(strip(emitted[0]), { id, day: TODAY, situation: "", thought: "She is unhappy", emotion: null, before: null, trap: null, balanced: "", after: null });
  actor.send({ type: "_blur", id, field: "thought" });
  assert.deepEqual(emitted[1].finished, ["thought"], "the thought is finished, which starts the suggestion");
  actor.send({ type: "_add" });
  const empty = actor.getSnapshot().context.drafts[1].id;
  actor.send({ type: "_blur", id: empty, field: "situation" });
  assert.equal(emitted.length, 2, "an empty sheet is not saved");
});

test("Done folds one sheet, saved with every box finished; a blank new one sends nothing", async () => {
  const { actor, emitted, ctx } = await start();
  actor.send({ type: "_add" });
  actor.send({ type: "_add" });
  const [first, second] = ctx().drafts.map((d) => d.id);
  actor.send({ type: "_done", id: first });
  assert.equal(emitted.length, 0);
  actor.send({ type: "_edit", id: second, field: "situation", value: "Meeting" });
  actor.send({ type: "_done", id: second });
  assert.equal(emitted.length, 1);
  assert.deepEqual(emitted[0].finished, ["situation", "thought", "balanced"]);
  assert.deepEqual(ctx().drafts, []);
});

test("folded with everything empty, a kept one is removed by saving it empty; Delete saves it empty after what waited", async () => {
  const { actor, emitted, ctx } = await start({ [TODAY]: [tr(A, TODAY, { situation: "X" }), tr(B, TODAY, { thought: "Y", before: 40 })] });
  await flush();
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_edit", id: A, field: "situation", value: "" });
  actor.send({ type: "_done", id: A });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].situation, "");
  assert.equal(emitted[0].finished, undefined, "a removal names no box");

  actor.send({ type: "_open", id: B });
  actor.send({ type: "_edit", id: B, field: "balanced", value: "Fairer" });
  actor.send({ type: "_delete", id: B });
  assert.equal(emitted.length, 3);
  assert.equal(emitted[1].balanced, "Fairer", "what waited goes first, so Undo brings it back");
  assert.deepEqual(
    { ...strip(emitted[2]), id: undefined },
    { id: undefined, day: TODAY, situation: "", thought: "", emotion: null, before: null, trap: null, balanced: "", after: null },
  );
  assert.deepEqual(ctx().drafts, []);
});

test("a feeling picked in this sheet's picker is saved at once, typing waiting first in its own save", async () => {
  const { actor, emitted, ctx } = await start();
  actor.send({ type: "_add" });
  const id = ctx().drafts[0].id;
  actor.send({ type: "_edit", id, field: "situation", value: "Late" });
  actor.send({ type: "emotion.picked", for: pickerId(id, "before"), emotion: "Anxious", energy: 0.6, pleasantness: -0.6, intensity: null, mapped: true });
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].emotion, null, "the typing alone");
  assert.deepEqual(emitted[1].emotion, ANXIOUS);
  assert.equal(emitted[1].situation, "Late");
  actor.send({ type: "emotion.picked", for: pickerId(id, "before"), emotion: "Anxious", energy: 0.6, pleasantness: -0.6, intensity: 80, mapped: true });
  assert.equal(emitted.at(-1).before, 80);
  actor.send({ type: "emotion.picked", for: pickerId(id, "after"), emotion: "Anxious", energy: 0.6, pleasantness: -0.6, intensity: 35, mapped: true });
  assert.equal(emitted.at(-1).after, 35);
  const count = emitted.length;
  actor.send({ type: "emotion.picked", for: pickerId(id, "after"), emotion: "Anxious", energy: 0.6, pleasantness: -0.6, intensity: 35, mapped: true });
  actor.send({ type: "emotion.picked", for: pickerId(B, "before"), emotion: "Sad", energy: -0.6, pleasantness: -0.6, intensity: 10, mapped: true });
  actor.send({ type: "emotion.picked", for: "feeling", emotion: "Sad", energy: -0.6, pleasantness: -0.6, intensity: 10, mapped: true });
  assert.equal(emitted.length, count, "the same value, another sheet's picker or another view's is not saved");
  actor.send({ type: "emotion.picked", for: pickerId(id, "before"), emotion: "Wobbly", energy: null, pleasantness: null, intensity: 80, mapped: false });
  assert.deepEqual(emitted.at(-1).emotion, { word: "Wobbly", energy: null, pleasantness: null, mapped: false });
  actor.send({ type: "emotion.picked", for: pickerId(id, "before"), emotion: "", energy: null, pleasantness: null, intensity: 80, mapped: false });
  assert.equal(emitted.at(-1).emotion, null, "a cleared word");
});

test("a feeling cleared from a new sheet holding nothing else sends nothing; from a kept one it removes it", async () => {
  const { actor, emitted, ctx } = await start({ [TODAY]: [tr(A, TODAY, { emotion: ANXIOUS })] });
  await flush();
  actor.send({ type: "_add" });
  const id = ctx().drafts[0].id;
  actor.send({ type: "emotion.picked", for: pickerId(id, "before"), emotion: "Sad", energy: -0.6, pleasantness: -0.6, intensity: null, mapped: true });
  actor.send({ type: "emotion.picked", for: pickerId(id, "before"), emotion: "", energy: null, pleasantness: null, intensity: null, mapped: false });
  assert.equal(emitted.length, 1, "the pick, then nothing for the clearing");
  actor.send({ type: "_open", id: A });
  actor.send({ type: "emotion.picked", for: pickerId(A, "before"), emotion: "", energy: null, pleasantness: null, intensity: null, mapped: false });
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1].emotion, null);
});

test("a trap chosen is saved at once; one the evaluator does not offer is ignored", async () => {
  const { actor, emitted, ctx } = await start({ [TODAY]: [tr(A, TODAY, { thought: "She hates me" })] });
  await flush();
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_trap", id: A, option: "01M6F0VJ1ZZZZZZZZZZZZZZZZZ" });
  assert.equal(emitted.length, 0);
  actor.send({ type: "_trap", id: A, option: MIND });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].trap, MIND);
  assert.equal(ctx().drafts[0].trap, MIND);
  actor.send({ type: "_trap", id: A, option: MIND });
  assert.equal(emitted.length, 1, "the same trap again is no change");
});

test("the trap part: chips from the evaluator, the suggestion's tag and line while none is chosen, the hint until a thought", async () => {
  const context = { evaluators: EVALUATORS, thoughtRecords: [tr(A, TODAY, { thought: "She hates me", suggestion: { option: MIND, sure: true } })] };
  const draft = { ...tr(A, TODAY, { thought: "She hates me" }) };
  const field = trapField(context, draft);
  assert.deepEqual(field.chips.map((c) => [c.name, c.tag, c.chosen]), [["Jumping to conclusions", "Suggested", false], ["Labeling", null, false], ["No trap", null, false]]);
  assert.deepEqual(field.why, { name: "Jumping to conclusions", description: "Assumes to know what other people think." });
  assert.equal(field.hint, null);

  context.thoughtRecords[0].suggestion = { option: MIND, sure: false };
  assert.equal(trapField(context, draft).chips[0].tag, "Not sure");

  const chosen = trapField(context, { ...draft, trap: LABEL });
  assert.deepEqual(chosen.chips.map((c) => [c.tag, c.chosen]), [[null, false], [null, true], [null, false]], "a chosen trap hides the suggestion");
  assert.equal(chosen.why, null);

  const fresh = trapField({ evaluators: EVALUATORS, thoughtRecords: [] }, tr(B, TODAY));
  assert.equal(fresh.hint, "The app suggests one once the thought is written.");
  assert.equal(trapField({ evaluators: EVALUATORS, thoughtRecords: [] }, tr(B, TODAY, { thought: "x" })).hint, null);

  assert.equal(trapField({ evaluators: [], thoughtRecords: [] }, draft), null, "no evaluator listed, no trap part");
  const removing = [{ ...EVALUATORS[0], questions: [{ ...EVALUATORS[0].questions[0], options: [] }] }];
  assert.equal(trapOptions({ evaluators: removing }), null);
});

test("a folded card says the situation, the thought, the balanced thought and the shift line", () => {
  const context = { evaluators: EVALUATORS };
  const full = tr(A, TODAY, { situation: " Moved the 1:1 ", thought: "She is unhappy", balanced: "She moved others", emotion: ANXIOUS, before: 80, after: 35, trap: MIND });
  assert.deepEqual(cardOf(context, full), {
    situation: "Moved the 1:1",
    thought: "She is unhappy",
    balanced: "She moved others",
    shift: { word: "Anxious", before: 80, after: 35, down: true, trap: { name: "Jumping to conclusions", tag: null } },
  });
  assert.equal(cardOf(context, { ...full, after: 90 }).shift.down, false);
  const unsure = cardOf(context, tr(A, TODAY, { thought: "Tomorrow", emotion: ANXIOUS, before: 60, suggestion: { option: LABEL, sure: false } }));
  assert.deepEqual(unsure.shift, { word: "Anxious", before: 60, after: null, down: false, trap: { name: "Labeling", tag: "Not sure" } });
  assert.equal(cardOf(context, tr(A, TODAY, { thought: "x" })).shift, null, "nothing to say, no line");
  assert.deepEqual(cardOf(context, tr(A, TODAY, { trap: NONE })).shift.trap, { name: "No trap", tag: null });
  assert.equal(cardOf({ evaluators: [] }, full).shift.trap, null, "an unknown trap is not named");
});

test("an earlier day's thought records open to be read: no new one, no typing, no pick, no save on fold", async () => {
  const { actor, emitted, ctx } = await start({ [EARLIER]: [tr(B, EARLIER, { situation: "Old" })] });
  actor.send({ type: "day.shown", day: EARLIER });
  await flush();
  assert.equal(writable(ctx()), false);
  actor.send({ type: "add" });
  actor.send({ type: "_add" });
  assert.deepEqual(ctx().drafts, []);
  actor.send({ type: "_open", id: B });
  actor.send({ type: "_edit", id: B, field: "situation", value: "New" });
  actor.send({ type: "_trap", id: B, option: MIND });
  actor.send({ type: "emotion.picked", for: pickerId(B, "before"), emotion: "Sad", energy: -0.6, pleasantness: -0.6, intensity: 10, mapped: true });
  actor.send({ type: "_delete", id: B });
  actor.send({ type: "_done", id: B });
  assert.equal(emitted.length, 0);
});

test("yesterday is written on while the journal page says so, and the day closing saves what waited", async () => {
  const { actor, emitted, ctx, clock } = await start({ [EARLIER]: [tr(B, EARLIER, { situation: "Late" })] });
  actor.send({ type: "day.shown", day: EARLIER, writable: true });
  await flush();
  actor.send({ type: "_open", id: B });
  actor.send({ type: "_edit", id: B, field: "situation", value: "Late night" });
  actor.send({ type: "day.shown", day: EARLIER, writable: false });
  assert.equal(emitted.length, 1);
  assert.equal(writable(ctx()), false);
  clock.increment(400);
  assert.equal(emitted.length, 1);
});

test("an open sheet follows a change only while nothing typed waits, and closes when its record goes", async () => {
  const { actor, ctx } = await start({ [TODAY]: [tr(A, TODAY, { situation: "One" })] });
  await flush();
  actor.send({ type: "_open", id: A });
  actor.send({ type: "thought-record.changed", thoughtRecord: tr(A, TODAY, { situation: "Undone", trap: MIND }, { version: 2 }) });
  assert.equal(ctx().drafts[0].situation, "Undone");
  assert.equal(ctx().drafts[0].trap, MIND);
  actor.send({ type: "_edit", id: A, field: "situation", value: "Typed" });
  actor.send({ type: "thought-record.changed", thoughtRecord: tr(A, TODAY, { situation: "Elsewhere" }, { version: 3 }) });
  assert.equal(ctx().drafts[0].situation, "Typed");
  actor.send({ type: "thought-record.deleted", id: A, day: TODAY });
  assert.deepEqual(ctx().drafts, []);
});

test("the sheets left unfolded open again after a reload; one gone or of another day does not", async () => {
  const unfolded = { read: (day) => (day === TODAY ? [B, A, "01K6TEST00000000000000GONE"] : []) };
  const { ctx } = await start({ [TODAY]: [tr(A, TODAY, { situation: "One" }), tr(B, TODAY, { situation: "Two" })] }, { unfolded });
  assert.deepEqual(ctx().drafts.map((d) => d.id), [B, A]);
});

test("the Vim keys preference is read at start and followed; a copied text goes into Vim's register", async () => {
  const pushed = [];
  const { actor, ctx } = await start({}, { vimKeys: true, pushRegister: (t) => pushed.push(t) });
  assert.equal(ctx().vimKeys, true);
  actor.send({ type: "settings.changed", vimKeys: false });
  assert.equal(ctx().vimKeys, false);
  actor.send({ type: "text.copied", text: "A passage" });
  actor.send({ type: "link.copied", text: "[x](note:1)" });
  assert.deepEqual(pushed, ["A passage", "[x](note:1)"]);
  const none = await start({}, { evaluators: null });
  assert.deepEqual(none.ctx().evaluators, [], "without the evaluators fact there are no traps");
});

test("the evaluator's changes are followed: a new option, and the evaluator gone", async () => {
  const { actor, ctx } = await start({}, { evaluators: [] });
  assert.equal(trapOptions(ctx()), null);
  actor.send({ type: "evaluator.changed", evaluator: EVALUATORS[0] });
  assert.equal(trapOptions(ctx()).length, 3);
  actor.send({ type: "evaluator.deleted", id: TRAPS });
  assert.equal(trapOptions(ctx()), null);
});

test("the arrows always step through the rows, the Vim letters only with Vim keys on; past either end is left to the page", () => {
  const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...mods });
  assert.equal(rowAction(key("ArrowDown"), false), "down");
  assert.equal(rowAction(key("ArrowUp"), true), "up");
  assert.equal(rowAction(key("j"), false), null);
  assert.equal(rowAction(key("j"), true), "down");
  assert.equal(rowAction(key("k"), true), "up");
  assert.equal(rowAction(key("g"), true), "g");
  assert.equal(rowAction(key("g"), true, true), "first");
  assert.equal(rowAction(key("G"), true), "last");
  assert.equal(rowAction(key("o"), true), "add");
  assert.equal(rowAction(key("j", { ctrlKey: true }), true), null);
  assert.equal(rowTarget("down", 0, 2), 1);
  assert.equal(rowTarget("up", 1, 2), 0);
  assert.equal(rowTarget("down", 1, 2), "leave");
  assert.equal(rowTarget("up", 0, 2), "leave");
  assert.equal(rowTarget("last", 0, 3), 2);
});

test("the chips move with ← and →, and h and l only with Vim keys on", () => {
  const key = (k) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, isComposing: false });
  assert.equal(chipMove(key("ArrowRight"), false), 1);
  assert.equal(chipMove(key("ArrowLeft"), false), -1);
  assert.equal(chipMove(key("l"), false), null);
  assert.equal(chipMove(key("l"), true), 1);
  assert.equal(chipMove(key("h"), true), -1);
  assert.equal(chipMove({ ...key("ArrowRight"), altKey: true }, true), null);
});

test("j on a box's last line and k on its first move on, only in Vim's normal mode with nothing typed half", () => {
  const key = (k) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, isComposing: false });
  const normal = { insertMode: false, visualMode: false, inputState: {} };
  assert.equal(boxEdge(key("j"), normal, 2, { first: 1, last: 2 }), "down");
  assert.equal(boxEdge(key("k"), normal, 1, { first: 1, last: 2 }), "up");
  assert.equal(boxEdge(key("j"), normal, 1, { first: 1, last: 2 }), null);
  assert.equal(boxEdge(key("j"), { ...normal, insertMode: true }, 2, { first: 1, last: 2 }), null);
  assert.equal(boxEdge(key("j"), { ...normal, inputState: { operator: "d" } }, 2, { first: 1, last: 2 }), null);
  assert.equal(boxEdge(key("j"), null, 2, { first: 1, last: 2 }), null);
});
