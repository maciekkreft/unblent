import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createActor, SimulatedClock } from "xstate";
import { Validator } from "@cfworker/json-schema";
import { machine, ERROR_SENTENCES, dateOf, marksOf, sayMarks, sureOf, statusOf, cardBoxes, writable, rowAction, rowTarget, boxEdge } from "../machine.js";

const json = (name) => JSON.parse(readFileSync(new URL(`../events/${name}.json`, import.meta.url), "utf8"));
const SCHEMAS = { "choice-point.saved": json("choice-point.saved") };
const recorded = [];

const NOW = new Date(2026, 9, 14, 9, 30).getTime();
const TODAY = "2026-10-14";
const EARLIER = "2026-10-12";
const A = "01K6TEST000000000000000CP1";
const B = "01K6TEST000000000000000CP2";

const cp = (id, day, texts = {}, rest = {}) => ({
  id,
  day,
  situation: "",
  thoughts: "",
  away: "",
  towards: "",
  ...texts,
  createdAt: "2026-10-14T07:30:00.000Z",
  version: 1,
  pending: false,
  removing: false,
  ...rest,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

// `days` maps a date to the choice points the fact answers for it; `vimKeys` is the
// settings fact's answer, or none when the page holds no settings.
// `checks` is what choice-point-checks answers for a day, and `evaluators` the evaluators
// fact's list; left out, the page holds neither fact.
async function start(days = {}, vimKeys, { checks, evaluators, unfolded } = {}) {
  let n = 0;
  const asked = [];
  const checksAsked = [];
  const evaluatorsAsked = [];
  const clock = new SimulatedClock();
  const actor = createActor(machine, {
    clock,
    input: {
      ask: (target, name, payload) => {
        if (target === "settings") return Promise.resolve(vimKeys == null ? { error: "no-answerer" } : { vimKeys });
        if (target === "choice-point-checks") {
          checksAsked.push(payload.day);
          return Promise.resolve(checks ? checks(payload.day) : { error: "no-answerer" });
        }
        if (target === "evaluators") {
          evaluatorsAsked.push(payload.day);
          const listed = typeof evaluators === "function" ? evaluators(payload.day) : evaluators;
          return Promise.resolve(listed ? { evaluators: listed } : { error: "no-answerer" });
        }
        asked.push({ target, name, payload });
        return Promise.resolve({ choicePoints: days[payload.day] ?? [] });
      },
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
  return { actor, clock, emitted, asked, checksAsked, evaluatorsAsked, ctx: () => actor.getSnapshot().context, state: () => actor.getSnapshot().value };
}

const saves = (emitted) => emitted.filter((e) => e.type === "choice-point.saved");

// Every emit of the suite matches its schema.
after(() => {
  for (const { type, ...rest } of recorded) assert.ok(new Validator(SCHEMAS[type], "2020-12").validate(rest).valid, JSON.stringify({ type, ...rest }));
});

test("it shows today until the journal page says which day it shows, then follows day.shown", async () => {
  assert.equal(dateOf(NOW), TODAY);
  const { actor, asked, ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "Dinner" })], [EARLIER]: [cp(B, EARLIER)] });
  assert.deepEqual(asked.at(-1), { target: "choice-points", name: "list", payload: { day: TODAY } });
  assert.deepEqual(ctx().choicePoints.map((r) => r.id), [A]);

  actor.send({ type: "day.shown", day: TODAY });
  await flush();
  assert.equal(asked.length, 1, "the same day is not asked again");

  actor.send({ type: "day.shown", day: EARLIER });
  await flush();
  assert.deepEqual(asked.at(-1).payload, { day: EARLIER });
  assert.equal(ctx().day, EARLIER);
  assert.deepEqual(ctx().choicePoints.map((r) => r.id), [B]);
});

// An add sent while the fact has not answered yet: `answer` is what it then says.
async function addDuringLoad(answer) {
  let answerNow;
  const sent = [];
  const actor = createActor(machine, {
    input: {
      ask: (target) => (target === "choice-points" ? new Promise((r) => (answerNow = r)) : Promise.resolve({ error: "no-answerer" })),
      send: (target, name) => sent.push(`${target}: ${name}`),
      mint: () => "01K6TEST000000000000000M01",
      now: () => NOW,
    },
  });
  actor.start();
  await new Promise((r) => setTimeout(r, 0));
  actor.send({ type: "add" });
  assert.deepEqual(actor.getSnapshot().context.drafts, [], "the day is not in yet");
  answerNow(answer);
  await new Promise((r) => setTimeout(r, 0));
  return { actor, sent };
}

test("an add during the load is not lost: the new sheet opens with the keyboard once the day is in", async () => {
  const { actor, sent } = await addDuringLoad({ choicePoints: [] });
  const { context } = actor.getSnapshot();
  assert.equal(context.drafts.length, 1);
  assert.equal(context.landing, 1);
  assert.deepEqual(sent, []);
});

test("an add during a load that fails gives the keyboard back to the row, and so does one after it", async () => {
  const { actor, sent } = await addDuringLoad({ error: "no-answerer" });
  assert.ok(actor.getSnapshot().matches("failed"));
  assert.deepEqual(sent, ["sheet-picker: focus"]);
  actor.send({ type: "add" });
  assert.equal(sent.length, 2);
});

test("an add during the load is dropped when the user moves to another day", async () => {
  let answerNow;
  const actor = createActor(machine, {
    input: {
      ask: (target) => (target === "choice-points" ? new Promise((r) => (answerNow = r)) : Promise.resolve({ error: "no-answerer" })),
      mint: () => "01K6TEST000000000000000M01",
      now: () => NOW,
    },
  });
  actor.start();
  await new Promise((r) => setTimeout(r, 0));
  actor.send({ type: "add" });
  actor.send({ type: "day.shown", day: "2026-10-13", writable: true });
  answerNow({ choicePoints: [] });
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(actor.getSnapshot().matches("ready"));
  assert.deepEqual(actor.getSnapshot().context.drafts, []);
});

test("changes follow the shown day, a stale version is ignored, and a deleted one goes", async () => {
  const { actor, ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "v2" }, { version: 2 })] });
  actor.send({ type: "choice-point.changed", choicePoint: cp(A, TODAY, { situation: "v1" }, { version: 1 }) });
  assert.equal(ctx().choicePoints[0].situation, "v2", "an older version does not win");
  actor.send({ type: "choice-point.changed", choicePoint: cp(A, TODAY, { situation: "v3" }, { version: 3 }) });
  assert.equal(ctx().choicePoints[0].situation, "v3");
  actor.send({ type: "choice-point.changed", choicePoint: cp(B, EARLIER, { situation: "elsewhere" }) });
  assert.deepEqual(ctx().choicePoints.map((r) => r.id), [A], "another day's change passes by");
  actor.send({ type: "choice-point.deleted", id: A, day: TODAY });
  assert.deepEqual(ctx().choicePoints, []);
});

// The one open sheet's id, for the tests that open one.
const only = (ctx) => {
  assert.equal(ctx().drafts.length, 1);
  return ctx().drafts[0].id;
};

test("typing saves at a throttle, and at once on blur", async () => {
  const { actor, clock, emitted, ctx, state } = await start();
  actor.send({ type: "_add" });
  const id = only(ctx);
  assert.deepEqual(state(), { ready: "idle" });
  assert.equal(ctx().drafts[0].day, TODAY);

  actor.send({ type: "_edit", id, field: "situation", value: "D" });
  clock.increment(200);
  actor.send({ type: "_edit", id, field: "situation", value: "Dinner" });
  assert.equal(saves(emitted).length, 0, "nothing per keystroke");
  clock.increment(200);
  assert.deepEqual(saves(emitted), [{ type: "choice-point.saved", id, day: TODAY, situation: "Dinner", thoughts: "", away: "", towards: "" }]);

  actor.send({ type: "_edit", id, field: "away", value: "Checked my phone" });
  actor.send({ type: "_blur", id });
  assert.equal(saves(emitted).length, 2);
  assert.equal(saves(emitted)[1].away, "Checked my phone");
  clock.increment(1000);
  assert.equal(saves(emitted).length, 2, "the blur's save ended the window");
});

test("a line is finished for Jev on Enter or a move to another line, on blur, and on Done", async () => {
  const { actor, clock, emitted, ctx } = await start();
  actor.send({ type: "_add" });
  const id = only(ctx);
  actor.send({ type: "_edit", id, field: "away", value: "Checked my phone" });
  clock.increment(400);
  assert.equal(saves(emitted).at(-1).finished, undefined, "a save while typing finishes nothing");

  // Enter makes a paragraph (10): the line and a blank one before the new line.
  actor.send({ type: "_edit", id, field: "away", value: "Checked my phone\n\n" });
  actor.send({ type: "_finish", id, field: "away", lines: ["Checked my phone", ""] });
  assert.deepEqual(saves(emitted).at(-1).finished, [{ field: "away", text: "Checked my phone" }]);
  assert.equal(saves(emitted).at(-1).away, "Checked my phone\n\n", "saved at once with the new line");
  const count = saves(emitted).length;
  clock.increment(400);
  assert.equal(saves(emitted).length, count, "the finish's save ended the wait");

  actor.send({ type: "_finish", id, field: "away", lines: ["   "] });
  assert.equal(saves(emitted).length, count, "an empty line finishes nothing");

  actor.send({ type: "_edit", id, field: "away", value: "Checked my phone\n\nSnapped" });
  actor.send({ type: "_edit", id, field: "towards", value: "Breathe" });
  actor.send({ type: "_blur", id, field: "away" });
  assert.deepEqual(saves(emitted).at(-1).finished, [
    { field: "away", text: "Checked my phone" },
    { field: "away", text: "Snapped" },
  ], "a blur finishes every line of its box");

  actor.send({ type: "_done", id });
  assert.deepEqual(saves(emitted).at(-1).finished.map((l) => l.field), ["away", "away", "towards"], "Done finishes the whole sheet");
});

test("Done on a blank new choice point keeps nothing; Done after typing saves at once", async () => {
  const { actor, emitted, ctx } = await start();
  actor.send({ type: "_add" });
  actor.send({ type: "_done", id: only(ctx) });
  assert.deepEqual(ctx().drafts, []);
  assert.deepEqual(emitted, []);

  actor.send({ type: "_add" });
  const id = only(ctx);
  actor.send({ type: "_edit", id, field: "towards", value: "Listened" });
  actor.send({ type: "_done", id });
  assert.deepEqual(ctx().drafts, []);
  assert.equal(saves(emitted).length, 1);
  assert.equal(saves(emitted)[0].towards, "Listened");
});

test("a kept choice point opens with its texts and follows changes only while nothing waits to save", async () => {
  const { actor, clock, ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "Dinner" })] });
  actor.send({ type: "_open", id: A });
  assert.equal(ctx().drafts[0].situation, "Dinner");
  actor.send({ type: "choice-point.changed", choicePoint: cp(A, TODAY, { situation: "From the phone" }, { version: 2 }) });
  assert.equal(ctx().drafts[0].situation, "From the phone");
  actor.send({ type: "_edit", id: A, field: "situation", value: "Typed here" });
  actor.send({ type: "choice-point.changed", choicePoint: cp(A, TODAY, { situation: "Another" }, { version: 3 }) });
  assert.equal(ctx().drafts[0].situation, "Typed here", "what is on screen is not overwritten");
  clock.increment(400);
});

test("folded with every box empty, a kept one is removed by saving it empty; a new one sends nothing", async () => {
  const { actor, clock, emitted, ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "Dinner" })] });
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_edit", id: A, field: "situation", value: "" });
  clock.increment(400);
  actor.send({ type: "_blur", id: A });
  assert.deepEqual(emitted, [], "four empty boxes are not saved while the sheet is open");
  actor.send({ type: "choice-point.changed", choicePoint: cp(A, TODAY, { situation: "Dinner" }, { version: 2 }) });
  assert.equal(ctx().drafts[0].situation, "", "what was cleared is not refilled");
  actor.send({ type: "_done", id: A });
  assert.deepEqual(saves(emitted), [{ type: "choice-point.saved", id: A, day: TODAY, situation: "", thoughts: "", away: "", towards: "" }]);
  assert.deepEqual(ctx().drafts, []);

  actor.send({ type: "_add" });
  actor.send({ type: "_edit", id: only(ctx), field: "away", value: "x" });
  actor.send({ type: "_edit", id: only(ctx), field: "away", value: "" });
  actor.send({ type: "_done", id: only(ctx) });
  assert.equal(saves(emitted).length, 1, "a new one never kept sends nothing");
});

test("Delete saves the boxes empty after what waited, and nothing typed is saved later", async () => {
  const { actor, clock, emitted, ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "Dinner", away: "Left" })] });
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_delete", id: A });
  const empty = { type: "choice-point.saved", id: A, day: TODAY, situation: "", thoughts: "", away: "", towards: "" };
  assert.deepEqual(saves(emitted), [empty], "nothing waited, so only the empty save");
  assert.deepEqual(ctx().drafts, []);

  actor.send({ type: "choice-point.changed", choicePoint: cp(A, TODAY, { situation: "Dinner", away: "Left" }, { version: 2 }) });
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_edit", id: A, field: "towards", value: "Stay" });
  actor.send({ type: "_delete", id: A });
  const [typed, last] = saves(emitted).slice(1);
  assert.equal(typed.towards, "Stay", "what waited goes first, for the Undo to bring back");
  assert.equal(typed.finished, undefined, "no line is finished, so no check starts");
  assert.deepEqual(last, empty);
  actor.send({ type: "_blur", id: A, field: "towards" });
  clock.increment(400);
  assert.equal(saves(emitted).length, 3, "no save after the delete");
  assert.deepEqual(ctx().dirty, []);
});

test("Delete on a new one with nothing written sends nothing; with text it deletes that text; an earlier day ignores it", async () => {
  const { actor, clock, emitted, ctx } = await start({ [EARLIER]: [cp(B, EARLIER, { situation: "Old" })] });
  actor.send({ type: "_add" });
  actor.send({ type: "_delete", id: only(ctx) });
  assert.deepEqual(ctx().drafts, []);
  assert.deepEqual(emitted, []);

  actor.send({ type: "_add" });
  const id = only(ctx);
  actor.send({ type: "_edit", id, field: "away", value: "Left" });
  actor.send({ type: "_delete", id });
  assert.deepEqual(saves(emitted).map((e) => e.away), ["Left", ""], "typed text is kept for an Undo, then deleted");
  clock.increment(400);

  actor.send({ type: "day.shown", day: EARLIER, writable: false });
  await flush();
  actor.send({ type: "_open", id: B });
  actor.send({ type: "_delete", id: B });
  assert.equal(saves(emitted).length, 2);
  assert.equal(ctx().drafts.length, 1, "the sheet stays, to be read");
});

test("an earlier day's choice points open to be read: no new one, no typing, no save on fold", async () => {
  const { actor, emitted, ctx } = await start({ [EARLIER]: [cp(B, EARLIER, { situation: "Old" }), cp(A, EARLIER)] });
  actor.send({ type: "day.shown", day: EARLIER });
  await flush();
  assert.equal(writable(ctx()), false);
  actor.send({ type: "_add" });
  assert.deepEqual(ctx().drafts, [], "no new choice point on an earlier day");
  actor.send({ type: "_open", id: B });
  actor.send({ type: "_edit", id: B, field: "situation", value: "Changed" });
  assert.equal(ctx().drafts[0].situation, "Old");
  actor.send({ type: "_done", id: B });
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_done", id: A });
  assert.deepEqual(emitted, [], "an empty one kept from before is not removed from an earlier day");

  actor.send({ type: "day.shown", day: TODAY });
  await flush();
  assert.equal(writable(ctx()), true);
});

test("yesterday is written on while the journal page says it is, and turns read only in place when its hour runs out", async () => {
  const YESTERDAY = "2026-10-13";
  const { actor, clock, emitted, asked, ctx, state } = await start({ [YESTERDAY]: [cp(A, YESTERDAY, { situation: "Late" })] });
  actor.send({ type: "day.shown", day: YESTERDAY, writable: true });
  await flush();
  assert.equal(writable(ctx()), true, "the journal's word wins over the calendar");
  actor.send({ type: "add" });
  assert.equal(ctx().drafts.length, 1, "the add command works");
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_edit", id: A, field: "thoughts", value: "Tired" });

  const loads = asked.length;
  actor.send({ type: "day.shown", day: YESTERDAY, writable: false });
  assert.deepEqual(saves(emitted).map((e) => [e.id, e.day, e.thoughts]), [[A, YESTERDAY, "Tired"]], "what was typed while open is saved");
  assert.equal(writable(ctx()), false);
  assert.equal(asked.length, loads, "the same day is not asked for again");
  assert.deepEqual(ctx().drafts.map((d) => d.id).at(-1), A, "the open sheet stays, to be read");
  assert.equal(state().ready !== undefined, true);
  actor.send({ type: "_edit", id: A, field: "thoughts", value: "More" });
  actor.send({ type: "_add" });
  clock.increment(400);
  assert.equal(ctx().drafts.find((d) => d.id === A).thoughts, "Tired");
  assert.equal(ctx().drafts.length, 2);
  assert.equal(saves(emitted).length, 1);

  // A sender that does not say falls back to the calendar date.
  actor.send({ type: "day.shown", day: YESTERDAY });
  assert.equal(writable(ctx()), false);
  actor.send({ type: "day.shown", day: TODAY });
  await flush();
  assert.equal(writable(ctx()), true);
});

test("a choice point removed elsewhere while open closes", async () => {
  const { actor, ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "Dinner" })] });
  actor.send({ type: "_open", id: A });
  actor.send({ type: "choice-point.deleted", id: A, day: TODAY });
  assert.deepEqual(ctx().drafts, []);
});

test("each choice point folds on its own: several stay open, Done folds one, and a new day saves them all", async () => {
  const { actor, clock, emitted, ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "Dinner" }), cp(B, TODAY, { situation: "Work" })] });
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_open", id: B });
  actor.send({ type: "_add" });
  const added = ctx().drafts[2].id;
  assert.deepEqual(ctx().drafts.map((d) => d.id), [A, B, added], "opening one leaves the others open");

  actor.send({ type: "_edit", id: A, field: "thoughts", value: "Tight chest" });
  actor.send({ type: "_edit", id: B, field: "away", value: "Snapped" });
  clock.increment(400);
  assert.deepEqual(saves(emitted).map((e) => e.id), [A, B], "one throttle saves every sheet typed in");

  actor.send({ type: "_done", id: B });
  assert.deepEqual(ctx().drafts.map((d) => d.id), [A, added], "Done folds only its own sheet");

  actor.send({ type: "_edit", id: added, field: "towards", value: "Breathe" });
  actor.send({ type: "day.shown", day: EARLIER });
  assert.equal(saves(emitted).at(-1).towards, "Breathe");
  assert.equal(saves(emitted).at(-1).day, TODAY, "it stays with the day it was added to");
  await flush();
  assert.deepEqual(ctx().drafts, []);
});

test("a fact that cannot answer is an honest failure", async () => {
  const actor = createActor(machine, {
    input: { ask: () => Promise.resolve({ error: "no-answerer" }), mint: () => A, now: () => NOW },
  });
  actor.start();
  await flush();
  assert.equal(actor.getSnapshot().value, "failed");
});

test("the Vim keys preference is read at start and followed after; without settings it is off", async () => {
  assert.equal((await start()).ctx().vimKeys, false);
  const { actor, ctx } = await start({}, true);
  assert.equal(ctx().vimKeys, true);
  actor.send({ type: "_add" });
  actor.send({ type: "settings.changed", vimKeys: false });
  assert.equal(ctx().vimKeys, false, "followed while a sheet is open");
  assert.equal(ctx().drafts.length, 1, "the open sheet stays open");
});

// --- Jev's marks -------------------------------------------------------------------------

const EV = "01K6TEST0000000000000000E1";
const Q1 = "01K6TEST0000000000000000Q1";
const Q2 = "01K6TEST0000000000000000Q2";
const Q3 = "01K6TEST0000000000000000Q3";
const BEH = "01K6TEST0000000000000000O1";
const EMO = "01K6TEST0000000000000000O2";
const OVERT = "01K6TEST0000000000000000O3";
const COVERT = "01K6TEST0000000000000000O4";
const EVALUATORS = [
  {
    id: EV,
    name: "Therapy Goal",
    questions: [
      { id: Q1, kind: "pick", expect: BEH, options: [{ id: BEH, name: "Behavioral Goal", icon: "person-simple-walk" }, { id: EMO, name: "Emotional Goal" }] },
      { id: Q2, kind: "pick", name: "Behavior", options: [{ id: OVERT, name: "Overt behavior" }, { id: COVERT, name: "Covert behavior", icon: "brain" }] },
      { id: Q3, kind: "yesno", expect: "yes", options: [] },
    ],
  },
];
// Therapy Goal on Towards: the evaluator expects the goal's kind to be behavioural, its
// option drawn as the walking person; the behaviour's kind shown only for a behavioural
// goal, nothing expected. A box's own `expect` and `icons`, from before the evaluator held
// them, are ignored.
const TOWARDS_BOX = {
  evaluator: EV,
  questions: [
    { id: Q1, show: true, expect: EMO, when: null, icons: { [EMO]: "brain" } },
    { id: Q2, show: true, expect: OVERT, when: { question: Q1, option: BEH }, icons: {} },
  ],
};
const NONE = { evaluator: null, questions: [] };
const SETTINGS = { away: NONE, towards: TOWARDS_BOX, situation: NONE, thoughts: NONE };
const ans = (question, option, name, p) => ({ question, option, name, p });
const done = (text, answers) => ({ field: "towards", text, status: "done", answers });

test("a line's marks follow the box's settings: shown, only when, expected; the glyph is the option's icon", () => {
  assert.deepEqual(marksOf(TOWARDS_BOX, { field: "towards", text: "x", status: "pending", answers: [] }), [{ pending: true }]);
  assert.deepEqual(marksOf(TOWARDS_BOX, { field: "towards", text: "x", status: "failed", answers: [] }), []);
  assert.deepEqual(marksOf(NONE, done("x", [ans(Q1, BEH, "Behavioral Goal", 0.9)])), [], "a box without an evaluator has no marks");

  const call = marksOf(TOWARDS_BOX, done("Call Anna", [ans(Q1, BEH, "Behavioral Goal", 0.96), ans(Q2, OVERT, "Overt behavior", 0.97)]), EVALUATORS);
  assert.deepEqual(
    call.map((m) => [m.icon, m.tone]),
    [["person-simple-walk", "right"], ["check", "plain"]],
    "the option's icon, then an option given none: a check, uncoloured when nothing is expected",
  );
  const notice = marksOf(TOWARDS_BOX, done("Notice", [ans(Q1, BEH, "Behavioral Goal", 0.83), ans(Q2, COVERT, "Covert behavior", 0.88)]), EVALUATORS);
  assert.deepEqual(notice.map((m) => m.icon), ["person-simple-walk", "brain"]);

  const calm = marksOf(TOWARDS_BOX, done("Feel calm", [ans(Q1, EMO, "Emotional Goal", 0.92), ans(Q2, COVERT, "Covert behavior", 0.6)]), EVALUATORS);
  assert.deepEqual(
    calm.map((m) => [m.icon, m.tone, m.expected]),
    [["warning", "wrong", "Behavioral Goal"]],
    "not the expected answer, with no icon of its own: a warning, whatever the box's old icons say; the second question only when the first is behavioural",
  );
  const withIcon = EVALUATORS.map((e) => ({ ...e, questions: e.questions.map((q) => (q.id === Q1 ? { ...q, options: q.options.map((o) => ({ ...o, icon: "heart" })) } : q)) }));
  const wrong = marksOf(TOWARDS_BOX, done("Feel calm", [ans(Q1, EMO, "Emotional Goal", 0.92)]), withIcon);
  assert.deepEqual(wrong.map((m) => [m.icon, m.tone]), [["heart", "wrong"]], "an option's icon stands also when it is not the one expected, still red");
  const feet = EVALUATORS.map((e) => ({ ...e, questions: e.questions.map((q) => (q.id === Q1 ? { ...q, options: q.options.map((o) => ({ ...o, icon: o.id === BEH ? "footprints" : "hand-palm" })) } : q)) }));
  assert.deepEqual(
    [ans(Q1, BEH, "Behavioral Goal", 0.9), ans(Q1, EMO, "Emotional Goal", 0.9)].map((a) => marksOf(TOWARDS_BOX, done("x", [a]), feet)[0].icon),
    ["footprints", "hand-palm"],
  );

  const yesno = { evaluator: EV, questions: [{ id: Q3, show: true, expect: "no", when: null, icons: { yes: "brain", no: "trophy" } }] };
  assert.deepEqual(
    [ans(Q3, "yes", "Yes", 0.9), ans(Q3, "no", "No", 0.9)].map((a) => marksOf(yesno, done("Call", [a]), EVALUATORS).map((m) => [m.icon, m.tone])[0]),
    [["check", "right"], ["warning", "wrong"]],
    "a yes / no answer keeps the check and the warning",
  );

  const unexpected = EVALUATORS.map((e) => ({ ...e, questions: e.questions.map(({ expect, ...q }) => q) }));
  assert.deepEqual(
    marksOf(TOWARDS_BOX, done("Feel calm", [ans(Q1, EMO, "Emotional Goal", 0.9)]), unexpected).map((m) => [m.tone, m.icon, m.expected]),
    [["plain", "check", null]],
    "an evaluator that expects nothing: uncoloured, whatever the box once held",
  );
  const switched = EVALUATORS.map((e) => ({ ...e, questions: e.questions.map((q) => (q.id === Q1 ? { ...q, kind: "yesno" } : q)) }));
  assert.equal(marksOf(TOWARDS_BOX, done("Feel calm", [ans(Q1, "no", "No", 0.9)]), switched)[0].tone, "plain", "an option kept as expected while the question is yes / no expects nothing");
  const pending = EVALUATORS.map((e) => ({ ...e, questions: e.questions.map((q) => (q.id === Q1 ? { ...q, options: q.options.map((o) => (o.id === BEH ? { ...o, removing: true } : o)) } : q)) }));
  assert.equal(marksOf(TOWARDS_BOX, done("Feel calm", [ans(Q1, EMO, "Emotional Goal", 0.9)]), pending)[0].tone, "plain", "an expected option waiting out its removal expects nothing");

  const hidden = { ...TOWARDS_BOX, questions: [{ ...TOWARDS_BOX.questions[0], show: false }, TOWARDS_BOX.questions[1]] };
  assert.deepEqual(marksOf(hidden, done("Call", [ans(Q1, EMO, "Emotional Goal", 0.9), ans(Q2, OVERT, "Overt behavior", 0.9)])), [], "unticked, and only when unmet");
});

test("a hint names what was checked and its answer, and how sure Jev is shows as the mark's opacity", () => {
  const calm = marksOf(TOWARDS_BOX, done("Feel calm when she doesn't answer", [ans(Q1, EMO, "Emotional Goal", 0.92)]), EVALUATORS);
  assert.equal(sayMarks(calm), "Therapy Goal: Emotional Goal, you expect Behavioral Goal", "the evaluator's name, then the answer");
  const call = marksOf(TOWARDS_BOX, done("Call Anna", [ans(Q1, BEH, "Behavioral Goal", 0.7), ans(Q2, OVERT, "Overt behavior", 0.97)]), EVALUATORS);
  assert.equal(sayMarks(call), "Therapy Goal: Behavioral Goal · Behavior: Overt behavior", "a question's short name before the evaluator's");
  const unnamed = EVALUATORS.map((e) => ({ ...e, name: " " }));
  assert.equal(sayMarks(marksOf(TOWARDS_BOX, done("Feel calm", [ans(Q1, EMO, "Emotional Goal", 0.9)]), unnamed)), "Evaluator: Emotional Goal, you expect Behavioral Goal", "nothing else to name: Evaluator, so the form stays");
  assert.equal(sayMarks([{ pending: true }]), "Checking…");
  assert.deepEqual(call.map((m) => m.sure), [0.67, 1], "solid when sure, faded when not");
  assert.equal(sureOf(0.5), 0.33);
});

test("a card lists the boxes holding text, in the sheet's order, each line with its own marks", async () => {
  const record = cp(A, TODAY, { towards: "Call Anna\n\nFeel calm", situation: "Sunday\n  ", thoughts: "Tired" });
  const { actor, ctx } = await start({ [TODAY]: [record] }, undefined, {
    evaluators: EVALUATORS,
    checks: () => ({ settings: SETTINGS, choicePoints: [] }),
  });
  await flush();
  assert.deepEqual(cardBoxes(ctx(), record), [
    { field: "situation", lines: [{ text: "Sunday", marks: [] }] },
    { field: "thoughts", lines: [{ text: "Tired", marks: [] }] },
    { field: "towards", lines: [{ text: "Call Anna", marks: [] }, { text: "Feel calm", marks: [] }] },
  ]);
  actor.send({ type: "lines.checked", choicePoint: A, day: TODAY, lines: [done("Call Anna", [ans(Q1, BEH, "Behavioral Goal", 0.96)]), done("Gone since", [ans(Q1, EMO, "Emotional Goal", 0.9)])] });
  const towards = cardBoxes(ctx(), record).at(-1);
  assert.deepEqual(towards.lines.map((l) => l.marks.map((m) => m.tone)), [["right"], []], "a line matches by its text");
  assert.deepEqual(cardBoxes(ctx(), cp(B, TODAY)), [], "nothing written: no box");
});

test("the checks are asked by day, followed after, and pointed lines fill the status line", async () => {
  const CALM = "Feel calm when she doesn't answer";
  const record = cp(A, TODAY, { situation: "Sunday", towards: "Call Anna\n" + CALM });
  const report = (day, lines, error) => ({ choicePoint: A, day, lines, ...(error ? { error } : {}) });
  const { actor, ctx, checksAsked } = await start({ [TODAY]: [record] }, undefined, {
    evaluators: EVALUATORS,
    checks: (day) => ({ settings: SETTINGS, choicePoints: day === TODAY ? [report(TODAY, [done("Call Anna", [ans(Q1, BEH, "Behavioral Goal", 0.96)])])] : [] }),
  });
  assert.deepEqual(checksAsked, [TODAY]);
  const towardsTones = () => cardBoxes(ctx(), record).at(-1).lines.map((l) => l.marks.map((m) => m.tone));
  assert.deepEqual(towardsTones(), [["right"], []]);

  actor.send({
    type: "lines.checked",
    ...report(TODAY, [done("Call Anna", [ans(Q1, BEH, "Behavioral Goal", 0.96)]), done(CALM, [ans(Q1, EMO, "Emotional Goal", 0.92)])]),
  });
  actor.send({ type: "lines.checked", ...report(EARLIER, []) });
  assert.deepEqual(towardsTones(), [["right"], ["wrong"]], "the card shows the line's red mark");

  actor.send({ type: "_open", id: A });
  assert.equal(statusOf(ctx(), A), "", "saving is not reported");
  actor.send({ type: "_point", source: "cursor", id: A, field: "towards", text: CALM });
  assert.equal(statusOf(ctx(), A), "Therapy Goal: Emotional Goal, you expect Behavioral Goal");
  actor.send({ type: "_point", source: "hover", id: A, field: "towards", text: "Call Anna" });
  assert.equal(statusOf(ctx(), A), "Therapy Goal: Behavioral Goal", "the pointer wins over the cursor");
  actor.send({ type: "_point", source: "hover", id: A, field: null });
  actor.send({ type: "_point", source: "cursor", id: A, field: null });
  actor.send({ type: "lines.checked", ...report(TODAY, [], "no-key") });
  assert.equal(statusOf(ctx(), A), "Could not check: add your Jev key in Settings.");

  actor.send({ type: "_edit", id: A, field: "towards", value: "Call Anna and ask" });
  actor.send({ type: "_point", source: "cursor", id: A, field: "towards", text: "Call Anna and ask" });
  assert.equal(statusOf(ctx(), A), "Could not check: add your Jev key in Settings.", "an edited line has no answer to say");

  actor.send({ type: "day.shown", day: EARLIER });
  await flush();
  assert.deepEqual(checksAsked, [TODAY, EARLIER]);
  assert.deepEqual(ctx().checks.reports, {});
  assert.equal(ctx().checks.settings, SETTINGS, "the settings are kept across days");
});

// Your values, as evaluators presents it: one pick question per value, Serves expected,
// Goes against marked as against, its answers drawn as one mark.
const YV = "0000000000000000000000YVAS";
const SERVES = "0000000000000000000000SRVS";
const AGAINST = "0000000000000000000000AGST";
const UNRELATED = "0000000000000000000000NRTD";
const V1 = "01K6TEST0000000000000000V1";
const V2 = "01K6TEST0000000000000000V2";
const OPTIONS = [
  { id: SERVES, name: "Serves", description: "" },
  { id: AGAINST, name: "Goes against", description: "", against: true },
  { id: UNRELATED, name: "Unrelated", description: "" },
];
const valueQ = (id, name, meaning = "") => ({
  id,
  kind: "pick",
  text: `How does this action relate to the value “${name}”${meaning ? ` (${meaning})` : ""}?`,
  name,
  options: OPTIONS,
  expect: SERVES,
});
const yours = (values) => ({ id: YV, combined: true, derivedFrom: "values", questions: values.map(([id, name, meaning]) => valueQ(id, name, meaning)) });
const VALUES = yours([
  [V1, "Being a present parent", "time with the kids, phone away"],
  [V2, "Health"],
]);
const BOTH = { ...TOWARDS_BOX, also: [{ evaluator: YV, questions: [] }] };

test("Your values draws one compass mark after the box's own marks: green, red or uncoloured, naming the value", () => {
  const evaluators = [...EVALUATORS, VALUES];
  const behaviour = [ans(Q1, BEH, "Behavioral Goal", 0.96)];
  const line = (...values) => done("x", [...behaviour, ...values]);

  const pool = marksOf(BOTH, line(ans(V1, SERVES, "Serves", 0.95), ans(V2, SERVES, "Serves", 0.6)), evaluators);
  assert.deepEqual(pool.map((m) => [m.icon, m.tone]), [["person-simple-walk", "right"], ["compass", "right"]], "after the box's own mark");
  assert.equal(pool[1].name, "Serves Being a present parent", "the first value served, in the values' order");
  assert.equal(pool[1].sure, 1, "solid: Jev is sure of the deciding answer");

  const email = marksOf(BOTH, line(ans(V1, AGAINST, "Goes against", 0.7), ans(V2, UNRELATED, "Unrelated", 0.99)), evaluators);
  assert.deepEqual([email[1].tone, email[1].name], ["wrong", "Goes against Being a present parent"]);
  assert.ok(email[1].sure < 1, "faded: Jev is not sure the move goes against the value");
  assert.equal(sayMarks(email), "Therapy Goal: Behavioral Goal · Your values: Goes against Being a present parent", "no 'you expect' for a values mark");

  const mixed = marksOf(BOTH, line(ans(V1, AGAINST, "Goes against", 0.9), ans(V2, SERVES, "Serves", 0.9)), evaluators);
  assert.deepEqual([mixed[1].tone, mixed[1].name], ["wrong", "Goes against Being a present parent"], "going against any value wins over serving another");

  const both = marksOf(BOTH, line(ans(V2, AGAINST, "Goes against", 0.6), ans(V1, AGAINST, "Goes against", 0.95)), evaluators);
  assert.deepEqual([both[1].tone, both[1].name], ["wrong", "Goes against Being a present parent, Health"], "every value gone against, in the values' order");
  assert.equal(both[1].sure, 1, "the first against decides how sure it looks");

  const shoes = marksOf(BOTH, line(ans(V1, UNRELATED, "Unrelated", 0.97), ans(V2, UNRELATED, "Unrelated", 0.55)), evaluators);
  assert.deepEqual([shoes[1].icon, shoes[1].tone, shoes[1].name], ["compass", "plain", "Can't tell which of your values this serves"]);
  assert.equal(shoes[1].sure, sureOf(0.55), "the least sure answer, since every one had to miss");

  assert.deepEqual(marksOf(BOTH, line(), [...EVALUATORS, yours([])]).map((m) => m.icon), ["person-simple-walk"], "no values: no compass at all");
  assert.deepEqual(marksOf(BOTH, line(ans(V1, SERVES, "Serves", 0.9)), EVALUATORS).length, 1, "before the evaluators answer, no compass");

  const alone = { evaluator: YV, questions: [{ id: V1, show: false, when: null, expect: null, icons: {} }] };
  assert.deepEqual(
    marksOf(alone, done("x", [ans(V1, UNRELATED, "Unrelated", 0.9), ans(V2, SERVES, "Serves", 0.9)]), evaluators).map((m) => [m.icon, m.name]),
    [["compass", "Serves Health"]],
    "as the box's own evaluator, one compass and no mark per question, every value counting",
  );
});

test("a red values mark stands on the folded card's line; the shown day's values name the mark", async () => {
  const record = cp(A, EARLIER, { situation: "Weekend", towards: "Answer every work email" });
  const report = { choicePoint: A, day: EARLIER, lines: [done("Answer every work email", [ans(V1, AGAINST, "Goes against", 0.9)])] };
  const then = yours([[V1, "Family first"]]);
  const { actor, ctx, evaluatorsAsked } = await start({ [EARLIER]: [record] }, undefined, {
    evaluators: (day) => [...EVALUATORS, day === EARLIER ? then : VALUES],
    checks: () => ({ settings: { ...SETTINGS, towards: BOTH }, choicePoints: [] }),
  });
  actor.send({ type: "day.shown", day: EARLIER, writable: false });
  await flush();
  assert.deepEqual(evaluatorsAsked, [dateOf(NOW), EARLIER], "the evaluators are asked for the day shown");
  actor.send({ type: "lines.checked", ...report });
  assert.deepEqual(cardBoxes(ctx(), record).at(-1).lines[0].marks.map((m) => [m.icon, m.tone]), [["compass", "wrong"]]);

  actor.send({ type: "evaluator.changed", evaluator: { ...VALUES, name: "Your values", on: false } });
  actor.send({ type: "_open", id: A });
  actor.send({ type: "_point", source: "cursor", id: A, field: "towards", text: "Answer every work email" });
  assert.equal(statusOf(ctx(), A), "Your values: Goes against Family first", "an earlier day keeps that day's values when today's change");
  assert.equal(ctx().evaluators.find((e) => e.id === YV).on, false, "while the rest of the change is taken");
});

test("the sheets left unfolded open again after a reload; one gone or of another day does not", async () => {
  const unfolded = { read: (day) => (day === TODAY ? [B, "01K6TEST000000000000000GON", A] : []) };
  const { ctx } = await start({ [TODAY]: [cp(A, TODAY, { situation: "One" }), cp(B, TODAY, { situation: "Two" })] }, undefined, { unfolded });
  assert.deepEqual(ctx().drafts.map((d) => d.id), [B, A], "in the order they were opened");
});

// Text or a link copied in the reader goes into Vim's register (one per page), so p
// pastes it here, in any state.
test("a copied text or link goes into Vim's register", () => {
  const pushed = [];
  const actor = createActor(machine, {
    input: { ask: () => Promise.resolve({ error: "no-answerer" }), mint: () => "01K7TEST0000000000000C0001", now: () => 0, pushRegister: (text) => pushed.push(text) },
  }).start();
  actor.send({ type: "text.copied", text: "One.\n\nTwo." });
  actor.send({ type: "link.copied", id: "01K7TEST0000000000000H0001", text: "[q](note:01K7TEST0000000000000H0001)" });
  assert.deepEqual(pushed, ["One.\n\nTwo.", "[q](note:01K7TEST0000000000000H0001)"]);
  actor.stop();
});

test("Your values' marks name the value by the question's name, and fall back when it has none", () => {
  const named = yours([[V1, "Being a present parent"]]);
  named.questions[0].text = "Does this serve what matters?";
  const served = marksOf(BOTH, done("x", [ans(V1, SERVES, "Serves", 0.95)]), [...EVALUATORS, named]);
  assert.equal(served.at(-1).name, "Serves Being a present parent", "the name, not the text");

  delete named.questions[0].name;
  const against = marksOf(BOTH, done("x", [ans(V1, AGAINST, "Goes against", 0.95)]), [...EVALUATORS, named]);
  assert.equal(against.at(-1).name, "Goes against one of your values");
});

// --- The keys (12, "Vim keys") ------------------------------------------------------

test("the arrows always step through the rows, the Vim letters only with Vim keys on", () => {
  const key = (k, more = {}) => ({ key: k, ...more });
  assert.equal(rowAction(key("ArrowDown"), false), "down");
  assert.equal(rowAction(key("ArrowUp"), false), "up");
  assert.equal(rowAction(key("j"), false), null);
  assert.equal(rowAction(key("j"), true), "down");
  assert.equal(rowAction(key("k"), true), "up");
  assert.equal(rowAction(key("G"), true), "last");
  assert.equal(rowAction(key("o"), true), "add");
  assert.equal(rowAction(key("g"), true), "g");
  assert.equal(rowAction(key("g"), true, true), "first");
  assert.equal(rowAction(key("j", { ctrlKey: true }), true), null);
  assert.equal(rowAction(key("Enter"), true), null);
});

test("a move past the first row or the last is left to the page around the list", () => {
  assert.equal(rowTarget("down", 0, 3), 1);
  assert.equal(rowTarget("up", 2, 3), 1);
  assert.equal(rowTarget("first", 2, 3), 0);
  assert.equal(rowTarget("last", 0, 3), 2);
  assert.equal(rowTarget("up", 0, 3), "leave");
  assert.equal(rowTarget("down", 2, 3), "leave");
  assert.equal(rowTarget("add", 0, 3), null);
});

test("j on a box's last line and k on its first move on, only in Vim's normal mode with nothing typed half", () => {
  const normal = { insertMode: false, visualMode: false, inputState: { keyBuffer: [], prefixRepeat: [], motionRepeat: [], operator: null } };
  assert.equal(boxEdge({ key: "j" }, normal, 3, { first: 1, last: 3 }), "down");
  assert.equal(boxEdge({ key: "j" }, normal, 2, { first: 1, last: 3 }), null);
  assert.equal(boxEdge({ key: "k" }, normal, 1, { first: 1, last: 3 }), "up");
  assert.equal(boxEdge({ key: "k" }, normal, 2, { first: 1, last: 3 }), null);
  assert.equal(boxEdge({ key: "j" }, { ...normal, insertMode: true }, 3, { first: 1, last: 3 }), null);
  assert.equal(boxEdge({ key: "j" }, { ...normal, visualMode: true }, 3, { first: 1, last: 3 }), null);
  assert.equal(boxEdge({ key: "j" }, { ...normal, inputState: { ...normal.inputState, prefixRepeat: ["2"] } }, 3, { first: 1, last: 3 }), null);
  assert.equal(boxEdge({ key: "j" }, { ...normal, inputState: { ...normal.inputState, operator: "delete" } }, 3, { first: 1, last: 3 }), null);
  assert.equal(boxEdge({ key: "j" }, null, 3, { first: 1, last: 3 }), null);
});

test("Ollama off and Kev not downloaded each say what to do", () => {
  assert.match(ERROR_SENTENCES["local-off"], /Ollama isn't running on this Mac\. Open Ollama/);
  assert.match(ERROR_SENTENCES["no-model"], /run ollama pull kev:0.8b-mlx-bf16/);
  for (const sentence of Object.values(ERROR_SENTENCES)) assert.doesNotMatch(sentence, /^Jev /, "true for either decider");
});
