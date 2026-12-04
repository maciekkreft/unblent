import { setup, assign, fromPromise, enqueueActions, and } from "xstate";
import { ulid } from "ulid";

// The fact component that owns the evaluators (3.1), replicated (5) the way `notes` is:
// local-first, cached in the browser, numbering versions itself while signed out and
// syncing to the per-user server when signed in. Unlike a note an evaluator never
// conflicts: the last write wins, as the journal's detectors did, and a delete is a
// tombstone that always wins (5), which only a restore write (5) takes back. The view
// where the user acted emits evaluator.saved, evaluator.switched, evaluator.moved,
// evaluator.discarded and starter.ticked (4.3, fifth rule), and each is a step Undo and
// Redo reverse (12, Undo). Everything with a side effect (the store, the network, the
// ask) arrives through input, so this stays a pure definition importable in Node.

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const isId = (v) => typeof v === "string" && ULID.test(v);
const EXPECT = /^([0-9A-HJKMNP-TV-Z]{26}|yes|no)$/;
const str = (v) => (typeof v === "string" ? v : "");
// Your values' fixed id (see "Your values" below), needed here for its place in the list.
const YOURS_ID = "0000000000000000000000YVAS";
// The Eisenhower evaluator's fixed id (see "Eisenhower" below).
const EISENHOWER_ID = "0000000000000000000000EMTX";
// The Answers the prompt evaluator's fixed id (see "Answers the prompt" below).
const PROMPT_ID = "0000000000000000000000PRMT";
// The Thinking traps evaluator's fixed id (see "Thinking traps" below).
const TRAPS_ID = "01M6F0VJ1HT7PJE6NV8MBA7NJF";
const builtIn = (id) => id === YOURS_ID || id === EISENHOWER_ID || id === PROMPT_ID || id === TRAPS_ID;

// --- Records --------------------------------------------------------------------------

// Each part in one fixed shape and key order, so two copies of the same content compare
// equal as text. `removing` stays in the announced shape because a contract only grows
// (7.1); only a mark left in this browser's cache by the undo window of before is ever
// true, and it settles at the next load (settleAll). It is never sent to the server.
// An option's icon is kept only when it names one, and absent otherwise, so an option
// that never had one compares equal to one kept from before icons were offered.
const option = (o) =>
  o && isId(o.id)
    ? {
        id: o.id,
        name: str(o.name),
        description: str(o.description),
        ...(typeof o.icon === "string" && o.icon ? { icon: o.icon } : {}),
        removing: o.removing === true,
      }
    : null;

const question = (q) =>
  q && isId(q.id)
    ? {
        id: q.id,
        on: q.on !== false,
        kind: q.kind === "pick" ? "pick" : "yesno",
        text: str(q.text),
        yes: str(q.yes),
        no: str(q.no),
        options: (Array.isArray(q.options) ? q.options : []).map(option).filter(Boolean),
        removing: q.removing === true,
        ...(EXPECT.test(q.expect ?? "") ? { expect: q.expect } : {}),
      }
    : null;

// The expected answer holds only while it names an answer the question has: yes or no,
// or one of its options, whichever kind the
// question is now; the options are kept across a switch of kind, and so is the
// expectation, so switching back brings it back (a reader honours it only for its kind).
// Removing its option takes it away.
const fitExpect = (q) => {
  const { expect, ...rest } = q;
  const holds = expect === "yes" || expect === "no" || q.options.some((o) => o.id === expect);
  return holds ? { ...rest, expect } : rest;
};

const questionsOf = (list) => (Array.isArray(list) ? list : []).map(question).filter(Boolean);

// The try pages (8) an admin's evaluator is a starter for, by name, each once and in one
// order, so two copies of the same ticks compare equal.
const pagesOf = (list) => [...new Set((Array.isArray(list) ? list : []).filter((p) => typeof p === "string" && p))].sort();

// The steps that last wrote an evaluator in this browser (12, Undo): `step` its content and
// whether it is there, `onStep` its switch, `placeStep` its place, `tickStep` its ticks as
// a starter. Kept in the cache, never sent; a record the server brings has none, so a
// change from elsewhere refuses the step it overwrote.
const STAMPS = ["step", "onStep", "placeStep", "tickStep"];
const stampsOf = (r) => Object.fromEntries(STAMPS.filter((k) => typeof r[k] === "string").map((k) => [k, r[k]]));

const record = (r) => ({
  id: r.id,
  book: r.book,
  name: str(r.name),
  description: str(r.description),
  on: r.on !== false,
  questions: questionsOf(r.questions),
  version: Number.isInteger(r.version) && r.version >= 1 ? r.version : 1,
  removing: r.removing === true,
  starterFor: pagesOf(r.starterFor),
  ...stampsOf(r),
  ...(typeof r.updatedAt === "string" ? { updatedAt: r.updatedAt } : {}),
  ...(isPosition(r.position) ? { position: r.position } : {}),
  ...(r.deleted === true ? { deleted: true } : {}),
});

// --- Places in the list -----------------------------------------------------------------

// An evaluator's place in the list is a fractional index (5, an item's place is last
// write wins), the same design as a note's (notes/machine.js): a string that sorts by
// plain code-unit comparison, so an evaluator moved between two others takes a key
// between theirs and no other evaluator changes. The digits are in ASCII order, and a key
// never ends in the smallest digit, so there is always room before it.
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const KEY = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
export const isPosition = (value) => typeof value === "string" && value.length <= 200 && KEY.test(value);

// The key between a and b (a < b); "" stands for before everything, null for after.
function midpoint(a, b) {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? "0") === b[n]) n += 1;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)];
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da] + midpoint(a.slice(1), null);
}

// A key strictly between `after` and `before`, either null for the list's end. Out of
// order neighbours (a move computed against a list that changed meanwhile) place the
// evaluator just after `after`.
export function between(after, before) {
  const a = isPosition(after) ? after : "";
  const b = isPosition(before) && before > a ? before : null;
  return midpoint(a, b);
}

// An evaluator from before places existed has no key and keeps today's order, oldest
// first: its key is "z", its id and "V", so it sorts after every key `between` makes for
// a new evaluator and among its kind by id, the same on every device. The key is written
// down only when it is moved, so an edit never moves it.
// The built-in evaluators, until moved, go after them all: "zz" sorts after every such
// key, and among them by id.
export const positionOf = (r) => (isPosition(r.position) ? r.position : builtIn(r.id) ? "zz" : `z${r.id}V`);

// List order: by key, then by id where two keys are equal.
const byPosition = (a, b) => {
  const pa = positionOf(a);
  const pb = positionOf(b);
  return pa < pb ? -1 : pa > pb ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

// A new evaluator goes first (5): a key before every evaluator's.
function firstPosition(context) {
  let min = null;
  for (const r of context.evaluators.values()) {
    if (!visible(r)) continue;
    const p = positionOf(r);
    if (min === null || p < min) min = p;
  }
  return between(null, min);
}

// An outbox row with content (a save or a delete), as against one that only moves.
const hasContent = (row) => row != null && "name" in row;

// The questions as another device is told them: every mark stripped.
const bare = (questions) =>
  questions.map(({ removing, options, ...q }) => ({ ...q, options: options.map(({ removing: _, ...o }) => o) }));

// What a write carries, and what decides whether a change is a new version. A mark is
// never sent, so clearing one is not a change.
const content = (r) => ({
  book: r.book,
  name: r.name,
  description: r.description,
  on: r.on,
  questions: bare(r.questions),
  starterFor: pagesOf(r.starterFor),
});
const same = (a, b) => JSON.stringify(content(a)) === JSON.stringify(content(b));

// A tombstone is kept for the sync (5) but never listed or announced as a change.
const visible = (r) => r && !r.deleted;

// --- Your values ------------------------------------------------------------------------

// Your values is presented here, built from the values fact, the way books presents the
// journal (3.1, derived): one question per value, under fixed ids, kept with the Journal.
// The Journal's id is books' own; components never import each other, so it is repeated.
export const YOURS = YOURS_ID;
const JOURNAL = "00000000000000000000000JRN";
const YOURS_NAME = "Your values";
const YOURS_DESCRIPTION =
  "Checks how an action relates to each of your values: whether it serves the value, goes against it, or is unrelated.";
const SERVES = "0000000000000000000000SRVS";
const AGAINST = "0000000000000000000000AGST";
const UNRELATED = "0000000000000000000000NRTD";

// The same options on every value's question, so a mark means the same on every line.
const VALUE_OPTIONS = [
  { id: SERVES, name: "Serves", description: "Doing this lives out the value, builds it, or makes room for it.", removing: false },
  { id: AGAINST, name: "Goes against", description: "Doing this neglects the value, works against it, or gives it up for something else.", removing: false, against: true },
  { id: UNRELATED, name: "Unrelated", description: "Doing this neither serves the value nor goes against it; the value has nothing to do with it.", removing: false },
];

// The question's id is the value's, so an answer stays with its value when others change;
// its name is the value's, so a mark can name the value without reading the text.
const valueQuestion = (v) => {
  const meaning = v.meaning.trim().replace(/[.\s]+$/, "");
  return {
    id: v.id,
    on: true,
    kind: "pick",
    text: `How does this action relate to the value “${v.name.trim()}”${meaning ? ` (${meaning})` : ""}?`,
    name: v.name.trim(),
    yes: "",
    no: "",
    options: VALUE_OPTIONS,
    removing: false,
    expect: SERVES,
  };
};

// A values: read reply's values, or null when the values fact did not answer (a page
// without it, such as a try page), so Your values is not shown there at all.
const valuesOf = (reply) =>
  Array.isArray(reply?.values)
    ? reply.values.filter((v) => isId(v?.id) && typeof v.name === "string" && v.name.trim()).map((v) => ({ ...v, meaning: str(v.meaning) }))
    : null;

// What is stored of Your values is only what the user set on it: on or off and its place,
// as an ordinary row whose questions are left empty. Until the user sets either it is not
// stored at all, and is on and at the end of the list.
const yours = (context) => {
  const r = context.evaluators.get(YOURS);
  return visible(r) ? r : record({ id: YOURS, book: JOURNAL, name: YOURS_NAME, on: true, questions: [] });
};

// starterFor rides only on an evaluator that is a starter somewhere, so everyone else's
// evaluators are announced as before. Your values carries its questions from the values
// given, the current ones when none are.
const plain = (context, r) => {
  const { deleted, starterFor, step, onStep, placeStep, tickStep, ...rest } = r;
  return { ...rest, position: positionOf(r), ...(starterFor?.length ? { starterFor } : {}), pending: context.outbox.has(r.id) };
};
const announce = (context, r, values = context.values ?? []) =>
  r.id === YOURS
    ? { ...plain(context, r), book: JOURNAL, name: YOURS_NAME, description: YOURS_DESCRIPTION, questions: values.map(valueQuestion), derivedFrom: "values", combined: true }
    : plain(context, r);

// Your values is built only while Values and Choice Points is shown (3.1). Until `flags`
// answers (`hidden` is null) it counts as hidden, the same as a flagged view (8). Hiding
// it changes nothing that is stored: its switch and its place come back with it.
const yoursHidden = (context) => context.hidden === null || context.hidden.includes("choice-points");

// The hidden features from a `flags: read` reply; a page without `flags` (the reply is an
// error) hides nothing.
const hiddenOf = (reply) => (Array.isArray(reply?.hidden) ? reply.hidden : []);

// --- Eisenhower -------------------------------------------------------------------------

// The Eisenhower evaluator is built in: matrices asks it where each task of an Eisenhower
// Matrix goes, and finds it and its two questions by these fixed ids, so the ids never
// change and are the same in every account. Kept with the Journal.
export const EISENHOWER = EISENHOWER_ID;
export const URGENT = "0000000000000000000000RGNT";
export const IMPORTANT = "0000000000000000000000MPRT";
const EISENHOWER_DEFAULT = {
  id: EISENHOWER,
  book: JOURNAL,
  name: "Eisenhower",
  description: "Decides where a task goes in the Eisenhower Matrix.",
  on: true,
  questions: [
    {
      id: URGENT,
      kind: "yesno",
      text: "Is this task urgent?",
      yes: "A deadline within the next few days, someone waiting for it now, or a week's wait makes things clearly worse.",
      no: "Nothing bad happens if it waits a week or more.",
    },
    {
      id: IMPORTANT,
      kind: "yesno",
      text: "Is this task important?",
      yes: "It moves forward the person's own goals, health, money, work results or close relationships, or leaving it undone has serious consequences.",
      no: "It matters mostly to someone else, or it is routine, a distraction or a nice-to-have.",
    },
  ],
};

// What is stored of it is only what the user changed: until the user changes anything it
// is not stored and is as above; from then on it is an ordinary row, whole.
const eisenhower = (context) => {
  const r = context.evaluators.get(EISENHOWER);
  return visible(r) ? r : record(EISENHOWER_DEFAULT);
};

// Listed only while `flags` reports the Eisenhower Matrix shown (3.1), not before it answers,
// nor on a try page, which has no matrix. Hiding it changes nothing that is stored.
// A page without `flags` (its reply is an error) never shows it, since there it cannot be
// known that the feature is shown.
const eisenhowerShown = (context) => context.flagged === true && !context.hidden.includes("eisenhower-matrix") && !context.tryPage;

// --- Answers the prompt ------------------------------------------------------------------

// Answers the prompt is built in: prompt-sheets asks it whether each answer of a journal
// prompts sheet responds to its prompt, and finds it and its one question by these fixed
// ids. Kept with the Journal, stored and shown like Eisenhower.
export const PROMPT = PROMPT_ID;
export const ANSWERS = "0000000000000000000000NSWR";
const PROMPT_DEFAULT = {
  id: PROMPT,
  book: JOURNAL,
  name: "Answers the prompt",
  description: "Decides whether an answer in a journal prompts sheet responds to its prompt.",
  on: true,
  questions: [
    {
      id: ANSWERS,
      kind: "yesno",
      text: "Does the answer respond to what the prompt asks?",
      yes: "The answer is about what the prompt asks, including an honest short answer such as \"I don't know\", \"nothing today\" or \"not sure\".",
      no: "The answer is about something else than what the prompt asks.",
    },
  ],
};

const answersPrompt = (context) => {
  const r = context.evaluators.get(PROMPT);
  return visible(r) ? r : record(PROMPT_DEFAULT);
};

// Listed only while `flags` reports Journal prompts shown (3.1), by the same rule as
// Eisenhower.
const promptShown = (context) => context.flagged === true && !context.hidden.includes("journal-prompts") && !context.tryPage;

// --- Thinking traps ---------------------------------------------------------------------

// Thinking traps is built in: thought-records asks its one pick question which thinking
// trap a thought falls into, and finds it, the question and the No trap option by these
// fixed ids. They are the ids the Mac's bundled Thinking traps (mac/checks/evaluators.json)
// has always had, so a Mac that already holds that row shows one evaluator, not two, and
// its stored row wins as for Eisenhower, unless it is still the bundle's of 0.5.0 to 0.10.0
// (TRAPS_BUNDLED). Kept with the Journal.
export const TRAPS = TRAPS_ID;
export const TRAP_QUESTION = "01M6F0VJ1JRXDB4YJK2Z78V2AW";
export const NO_TRAP = "01M6F0VJ1GF21DNPXG5MWNFB9H";
const trap = (id, name, description, icon = "brain") => ({ id, name, description, icon });
const TRAPS_DEFAULT = {
  id: TRAPS,
  book: JOURNAL,
  name: "Thinking traps",
  description: "Names which of the ten thinking traps from David Burns's Feeling Good a thought falls into, if any. Write #thinking-traps above a list of thoughts.",
  on: true,
  questions: [
    {
      id: TRAP_QUESTION,
      kind: "pick",
      text: "Which thinking trap, if any, does this thought fall into?",
      options: [
        trap("01M6F0VJ1AQZ0J2TX9PAN7YR85", "All-or-nothing thinking", "Sees things in only two categories, such as perfect or worthless and success or failure, so anything short of perfect counts as a total failure."),
        trap("01M6F0VJ1KAJ3JXB53BGDFFD7Q", "Overgeneralization", "Treats one bad event as proof of an endless pattern of defeat, as if what went wrong once will keep going wrong, often with words such as always or never."),
        trap("01M6F0VJ1MEXCFCAWHPN3109YV", "Mental filter", "Fixes on one negative detail and dwells on it until the whole situation seems negative, even though most of it went well."),
        trap("01M6F0VJ1NJ7DPDMVV4ZXHF79S", "Disqualifying the positive", "Turns good experiences, successes or praise into nothing by insisting they do not count, were only luck or were said only to be kind, so a negative belief about oneself stays in place."),
        trap("01M6F0VJ1BAWPA1K3D771AQ3EJ", "Jumping to conclusions", "Reaches a negative conclusion that the facts do not support: mind reading, deciding without asking what others think or feel, or fortune telling, predicting that things will turn out badly as if it were already certain."),
        trap("01M6F0VJ1DEGR3K8GJ98ZQNJKN", "Magnification or minimization", "Blows a mistake, a flaw or a problem up far beyond its real size, as in catastrophizing, or shrinks one's own good qualities and efforts until they seem tiny, often while doing the opposite for other people."),
        trap("01M6F0VJ1PN5RFQ7G09RW0CNFM", "Emotional reasoning", "Takes a feeling as evidence of how things are, reasoning that because one feels something it must be true, as in I feel guilty, so I must have done something wrong."),
        trap("01M6F0VJ1EWNHNVDVYWWF3D5QR", "Should statements", "Holds oneself or others to fixed rules about how things should, must or ought to be, which brings guilt and frustration when aimed at oneself and anger when aimed at others."),
        trap("01M6F0VJ1F46R9Z1PBTNCK806B", "Labeling", "Sums up a whole person, oneself or someone else, with one harsh name, such as loser or idiot, because of one thing they did, instead of describing what was done."),
        trap("01M6F0VJ1Q7WHVS4YXT20RB1CT", "Personalization and blame", "Holds oneself responsible for an event that was not fully in one's control, or puts all the blame on other people or circumstances and overlooks one's own part."),
        trap(NO_TRAP, "No trap", "A balanced thought, a plain fact, a feeling named without a conclusion drawn from it, or a plan, that falls into none of these traps.", "check"),
      ],
    },
  ],
};

// The Thinking traps every Mac app from 0.5.0 to 0.10.0 was given from its bundle: six
// traps, switched off. A row still holding exactly this was never changed by its user, so
// it shows the built-in wording, with its own switch, place and version; nothing is
// written until the user changes it. A row the user changed in any way stays theirs.
const TRAPS_BUNDLED = {
  name: "Thinking traps",
  description: "Names the thinking trap a thought falls into, if any. Write #thinking-traps above a list of thoughts.",
  on: false,
  questions: [
    {
      id: TRAP_QUESTION,
      kind: "pick",
      text: "Which thinking trap, if any, does this thought fall into?",
      options: [
        trap("01M6F0VJ1AQZ0J2TX9PAN7YR85", "All-or-nothing", "Sees things in only two categories, with no middle ground, often with words such as always, never or ruined."),
        trap("01M6F0VJ1BAWPA1K3D771AQ3EJ", "Mind reading", "Assumes to know what other people think or feel without their saying so."),
        trap("01M6F0VJ1CRTJJYFPV07BR82TN", "Fortune telling", "Predicts that things will turn out badly, as if the future were already known."),
        trap("01M6F0VJ1DEGR3K8GJ98ZQNJKN", "Catastrophising", "Treats a setback as a disaster, or expects the worst possible outcome."),
        trap("01M6F0VJ1EWNHNVDVYWWF3D5QR", "Should statements", "Holds oneself or others to fixed rules of how things should or must be."),
        trap("01M6F0VJ1F46R9Z1PBTNCK806B", "Labelling", "Sums up oneself or another person in one harsh word, such as a failure or an idiot."),
        trap(NO_TRAP, "No trap", "A balanced thought, a plain fact or a plan, that falls into none of these traps.", "check"),
      ],
    },
  ],
};
const wording = (r) => JSON.stringify([r.name, r.description, r.on, questionsOf(r.questions)]);
const BUNDLED_WORDING = wording(record({ id: TRAPS, book: JOURNAL, ...TRAPS_BUNDLED }));
const DEFAULT_WORDING = { name: TRAPS_DEFAULT.name, description: TRAPS_DEFAULT.description, questions: questionsOf(TRAPS_DEFAULT.questions) };

const thinkingTraps = (context) => {
  const r = context.evaluators.get(TRAPS);
  if (!visible(r)) return record(TRAPS_DEFAULT);
  return wording(r) === BUNDLED_WORDING ? { ...r, ...DEFAULT_WORDING } : r;
};

// Listed while `flags` reports Thought Record shown, by the same rule as Eisenhower. A row
// already stored is listed whatever the feature, as the user's own evaluators are: every
// Mac was given this evaluator from its bundle before it was built in, and its hashtag
// checks (#thinking-traps) must not go away while Thought Record is held back.
const trapsShown = (context) => context.flagged === true && !context.hidden.includes("thought-records") && !context.tryPage;
const trapsListed = (context) => trapsShown(context) || (visible(context.evaluators.get(TRAPS)) && !context.tryPage);

// The built-in evaluators a list holds, beside the user's own.
const builtIns = (context, values, book) => [
  ...(values ? [yours(context)] : []),
  ...(eisenhowerShown(context) && (book === undefined || book === JOURNAL) ? [eisenhower(context)] : []),
  ...(promptShown(context) && (book === undefined || book === JOURNAL) ? [answersPrompt(context)] : []),
  ...(trapsListed(context) && (book === undefined || book === JOURNAL) ? [thinkingTraps(context)] : []),
];

// Your values is news only where the values fact is known to be, and while it is shown;
// Eisenhower only while it is shown.
function say(context, enqueue, r) {
  if (r.id === YOURS && (context.values === null || yoursHidden(context))) return;
  if (r.id === EISENHOWER && !eisenhowerShown(context)) return;
  if (r.id === PROMPT && !promptShown(context)) return;
  if (r.id === TRAPS && !trapsListed(context)) return;
  const evaluator = announce(context, r.id === TRAPS ? thinkingTraps(context) : r);
  enqueue.emit({ type: "evaluator.changed", evaluator });
}

// Your values joins the Journal's list (and the list of every book) only when the values
// fact answers, with the values in force on the day asked for, or today's (list.json).
function replyList(context, payload, reply) {
  const { book, day } = payload ?? {};
  const answer = (values) => {
    const evaluators = [...context.evaluators.values()]
      .filter((r) => visible(r) && !builtIn(r.id) && (book === undefined || r.book === book))
      .concat(builtIns(context, values, book))
      .sort(byPosition)
      .map((r) => announce(context, r, values ?? undefined));
    reply({ evaluators });
  };
  if (!(book === undefined || book === JOURNAL) || typeof context.ask !== "function" || yoursHidden(context)) return answer(null);
  Promise.resolve()
    .then(() => context.ask("values", "read", day ? { day } : {}))
    .then(valuesOf, () => null)
    .then(answer);
}

// --- The chat's tools (7.7) -------------------------------------------------------------

// The current values for Your values, or null where the values fact does not answer.
function withValues(context, then) {
  if (typeof context.ask !== "function" || yoursHidden(context)) return then(null);
  Promise.resolve()
    .then(() => context.ask("values", "read", {}))
    .then(valuesOf, () => null)
    .then(then);
}

const filled = (s) => typeof s === "string" && s.trim() !== "";
const liveOptions = (q) => q.options.filter((o) => !o.removing);

// The questions Jev can be asked, the same rule value-checks keeps (components never
// import each other): switched on, worded, and for a pick question two live options with
// distinct names, because Jev knows an option by its name (llm: decide).
const pickable = (q) => {
  const names = liveOptions(q).map((o) => str(o.name).trim());
  return names.length >= 2 && names.every((n) => n !== "") && new Set(names).size === names.length;
};
const askable = (q) => q.on !== false && !q.removing && filled(q.text) && (q.kind !== "pick" || pickable(q));

const toQuestion = (q) => {
  const asked = { id: q.id, instructions: q.text };
  if (q.kind === "pick") {
    asked.kind = "pick";
    asked.options = liveOptions(q).map((o) => ({ id: o.id, name: o.name, ...(filled(o.description) ? { description: o.description } : {}) }));
  } else {
    if (filled(q.yes)) asked.yes = q.yes;
    if (filled(q.no)) asked.no = q.no;
  }
  return asked;
};

// The expected answer by the name the model reads, honoured only for the question's kind.
const expectedOf = (q) =>
  q.kind === "pick" ? liveOptions(q).find((o) => o.id === q.expect)?.name : q.expect === "yes" ? "Yes" : q.expect === "no" ? "No" : undefined;

// An evaluator the chat may use: any of the account's, switched on or not, since the
// chat's own switch in Settings decides (7.7); not deleted, with a question to
// ask, its questions as announced (Your values' from the values given).
function usable(context, r, values) {
  if (!r || r.removing) return null;
  const evaluator = announce(context, r, values ?? undefined);
  const questions = evaluator.questions.filter(askable);
  return questions.length ? { ...evaluator, questions } : null;
}

// Every evaluator of the account, as the model reads it (queries/active.json).
function replyActive(context, reply) {
  withValues(context, (values) => {
    const evaluators = [...context.evaluators.values()]
      .filter((r) => visible(r) && !builtIn(r.id))
      .concat(builtIns(context, values))
      .sort(byPosition)
      .map((r) => usable(context, r, values))
      .filter(Boolean)
      .map((e) => ({
        id: e.id,
        name: e.name,
        description: e.description,
        book: e.book,
        ...(e.combined ? { combined: true } : {}),
        questions: e.questions.map((q) => {
          const expected = expectedOf(q);
          return {
            text: q.text,
            kind: q.kind,
            ...(q.kind === "pick"
              ? { options: liveOptions(q).map((o) => ({ name: o.name, description: o.description })) }
              : { yes: q.yes, no: q.no }),
            ...(expected ? { expected } : {}),
          };
        }),
      }));
    reply({ evaluators });
  });
}

// What llm: decide may answer instead of answers; anything else (a bus refusal) counts
// as unavailable.
const DECIDE_ERRORS = new Set(["signed-out", "no-key", "bad-key", "rate-limited", "overloaded", "invalid", "busy", "unavailable", "used-up", "paused", "blocked", "local-off", "no-model"]);
// How long a text waits when Jev is busy with another request (llm answers a second one
// busy), and how many times it is asked before busy is the answer: value-checks' pause.
export const CHECK_PAUSE_MS = 1500;
export const BUSY_TRIES = 5;

// Jev's answer to one question by name: the side a yes / no question leans to, or the
// option picked, with how likely it is; null when Jev gave none.
function answerOf(q, a) {
  if (!a || typeof a.p !== "number") return null;
  const p = Math.min(1, Math.max(0, a.p));
  if (q.kind === "pick") {
    const option = liveOptions(q).find((o) => o.id === a.choice);
    return option ? { answer: option.name, p } : null;
  }
  return p >= 0.5 ? { answer: "Yes", p } : { answer: "No", p: 1 - p };
}

// One text against the evaluator's questions. It passes when every expected answer was
// given, or, for an evaluator shown as one mark (combined), when any was and no answer goes
// against, as its mark is green only then: the rule of `combinedMark` in choice-point-cards
// and in line-checks, whose answers here are told by the option's `against`.
function judged(evaluator, text, answers) {
  const byId = new Map((Array.isArray(answers) ? answers : []).map((a) => [a?.id, a]));
  const out = [];
  let hits = 0;
  let expects = 0;
  let against = false;
  for (const q of evaluator.questions) {
    const got = answerOf(q, byId.get(q.id));
    if (got && q.kind === "pick" && liveOptions(q).some((o) => o.id === byId.get(q.id)?.choice && o.against)) against = true;
    const expected = expectedOf(q);
    const matches = expected !== undefined && got?.answer === expected;
    if (expected !== undefined) {
      expects += 1;
      if (matches) hits += 1;
    }
    if (got) out.push({ question: q.text, ...got, ...(expected !== undefined ? { expected, matches } : {}) });
  }
  const passed = expects === 0 || (evaluator.combined ? hits > 0 && !against : hits === expects);
  return { text, passed, answers: out };
}

// The chat checks texts with one evaluator (queries/evaluate.json): one llm: decide per
// text, in turn, a busy answer waited out and asked again.
function replyEvaluate(context, payload, reply) {
  const { evaluator: id, texts } = payload ?? {};
  const run = (values) => {
    const r =
      id === YOURS
        ? values
          ? yours(context)
          : null
        : id === EISENHOWER
          ? eisenhowerShown(context)
            ? eisenhower(context)
            : null
          : id === PROMPT
            ? promptShown(context)
              ? answersPrompt(context)
              : null
            : id === TRAPS
              ? trapsListed(context)
                ? thinkingTraps(context)
                : null
              : live(context, id);
    if (!r || r.removing) return reply({ error: "not-found" });
    const evaluator = usable(context, r, values);
    if (!evaluator) return reply({ error: "no-questions" });
    const questions = evaluator.questions.map(toQuestion);
    const decide = async (text) => {
      for (let tries = 1; ; tries += 1) {
        const answer = await Promise.resolve()
          .then(() => context.ask("llm", "decide", { state: { text }, questions }))
          .catch(() => ({ error: "unavailable" }));
        if (answer?.error === "busy" && tries < BUSY_TRIES) {
          await context.wait(CHECK_PAUSE_MS);
          continue;
        }
        return answer;
      }
    };
    (async () => {
      const results = [];
      for (const text of texts) {
        const answer = await decide(text);
        if (!Array.isArray(answer?.answers)) return reply({ error: DECIDE_ERRORS.has(answer?.error) ? answer.error : "unavailable" });
        results.push(judged(evaluator, text, answer.answers));
      }
      reply({ results });
    })();
  };
  if (typeof context.ask !== "function") return reply({ error: "unavailable" });
  if (id === YOURS) withValues(context, run);
  else run(null);
}

// --- Changes --------------------------------------------------------------------------

// The one place a changed record is kept, stored and announced. A change of content is
// a new version: signed out it is minted here; signed in the record keeps the version
// it holds, is queued in the outbox (coalesced by id, keeping the first unsynced base)
// and a drain is asked for. A change of marks only is stored and announced, not synced.
function commit(context, enqueue, given) {
  const next = { ...given, questions: given.questions.map(fitExpect) };
  const current = context.evaluators.get(next.id);
  const changed = !current || !same(current, next) || Boolean(next.deleted) !== Boolean(current.deleted);
  // A change of content is stamped here, signed in or out, so the editor can open a
  // book's most recently edited evaluator offline too; the server keeps the stamp.
  let r = changed ? { ...next, updatedAt: context.now() } : next;
  if (changed && context.userId == null) r = { ...r, version: current ? current.version + 1 : 1 };
  else if (current) r = { ...r, version: current.version };
  context.evaluators.set(r.id, r);
  enqueue(() => context.store.put(r).catch(() => {}));
  if (changed && context.userId != null) {
    const existing = context.outbox.get(r.id);
    let row = outboxRow(r, hasContent(existing) ? existing.baseVersion : current ? current.version : null);
    // A tombstone brought back by an Undo rides a restore write (5), naming the version of
    // the tombstone it takes back; onto a live row (the delete never sent) it is a plain write.
    // It carries the place too, which a tombstone on the server may never have been given.
    if (current?.deleted && !r.deleted) row = { ...outboxRow(r, current.version), restore: true, ...(isPosition(r.position) ? { position: r.position } : {}) };
    // The place rides the write only when this device set it (5: last write wins), so an
    // edit never carries a stale place over a move made on another device.
    if (isPosition(r.position) && (existing?.position !== undefined || !isPosition(current?.position))) row.position = r.position;
    context.outbox.set(r.id, row);
    enqueue(() => context.store.outboxPut(row).catch(() => {}));
  }
  if (r.deleted) {
    if (visible(current)) enqueue.emit({ type: "evaluator.deleted", id: r.id, book: r.book });
  } else {
    say(context, enqueue, r);
  }
  if (changed && context.userId != null) enqueue.raise({ type: "_drain" });
}

const outboxRow = (r, baseVersion) => ({
  id: r.id,
  ...content(r),
  baseVersion,
  ...(r.updatedAt ? { updatedAt: r.updatedAt } : {}),
  ...(r.deleted ? { deleted: true } : {}),
});

// The built-in evaluators are always there to switch or move, stored or not.
const live = (context, id) => {
  if (id === YOURS) return yours(context);
  if (id === EISENHOWER) return eisenhower(context);
  if (id === PROMPT) return answersPrompt(context);
  if (id === TRAPS) return thinkingTraps(context);
  const r = context.evaluators.get(id);
  return visible(r) ? r : null;
};

// A new id adds an evaluator to its book, switched on; a save to one already kept
// changes its name and its questions, and keeps its book and its tick. A deleted id
// stays deleted (5).
// A `journal` field in a save or a stored row is no longer read: the schemas keep it
// because contracts only grow (7.1), and a write leaving it out keeps the server's.
// Every save is a step (12, Undo); typing on in the one field the step last wrote joins
// it (textStep). A save that says the user left its field (`left`) ends the stretch after
// it, so typing there again is a step of its own.
function applySave(context, event, enqueue) {
  saveOnce(context, event, enqueue);
  if (!event.left || !context.stretch) return;
  context.stretch = null;
  enqueue.assign({ stretch: null });
}

function saveOnce(context, event, enqueue) {
  // Your values' name and questions come from the values; a save changes nothing of it.
  if (event.id === YOURS) return;
  // A built-in one is never deleted, but a Mac may hold a tombstone of Thinking traps from
  // before it was built in; a change brings it back with a restore write (commit).
  if (!isId(event.id) || (!builtIn(event.id) && context.evaluators.get(event.id)?.deleted)) return;
  const was = live(context, event.id);
  if (!was) {
    if (!isId(event.book)) return;
    const position = firstPosition(context);
    const next = record({ id: event.id, book: event.book, name: event.name, description: event.description, on: true, questions: event.questions, position });
    const step = textStep(context, null, next);
    commit(context, enqueue, { ...next, step: step.id });
    recordText(context, enqueue, step, context.evaluators.get(next.id));
    // The list places a new evaluator started with o or O once it exists; that move is
    // part of this one gesture (applyMove).
    context.added = { id: next.id, step: step.id, before: step.before };
    return enqueue.assign({ added: context.added });
  }
  const questions = questionsOf(event.questions);
  // A save from an editor without the description field keeps the one held.
  const description = typeof event.description === "string" ? event.description : was.description;
  const next = { ...was, name: str(event.name), description, questions };
  if (same(was, next)) return;
  const step = textStep(context, was, next);
  commit(context, enqueue, { ...next, step: step.id });
  recordText(context, enqueue, step, context.evaluators.get(next.id));
}

// The admin ticked or unticked an evaluator as a starter for a try page (8). Only the
// admin's sheet shows the ticks; the server keeps starterFor only from the admin (5).
// Each tick is a step (12, Undo).
function applyTick(context, { evaluator, page, on }, enqueue) {
  // Your values is built from each user's own values, and the other built-in ones are in
  // every account, so none is ever a starter.
  if (builtIn(evaluator)) return;
  const was = live(context, evaluator);
  if (!was) return;
  const starterFor = pagesOf(on ? [...was.starterFor, page] : was.starterFor.filter((p) => p !== page));
  if (JSON.stringify(starterFor) === JSON.stringify(was.starterFor)) return;
  const step = context.mint();
  commit(context, enqueue, { ...was, starterFor, tickStep: step });
  recordStep(context, enqueue, {
    id: step,
    label: `${on ? "tick" : "untick"} ${nameOf(was)} as a starter`,
    undo: { kind: "tick", id: was.id, starterFor: was.starterFor, ...priorOf(was.tickStep) },
    redo: { kind: "tick", id: was.id, starterFor, ...priorOf(was.tickStep) },
  });
}

// --- Starters on a try page (8) --------------------------------------------------------

// One starter as the visitor's own: new ids for it, its questions and their options, so
// nothing of the admin's is shared; kept with the Journal, switched on as every new
// evaluator is, and a starter for nothing. Later changes by the admin never reach it.
const copyOf = (starter, journal, newId) =>
  record({
    id: newId(),
    book: journal,
    name: starter.name,
    description: starter.description,
    on: true,
    questions: questionsOf(starter.questions).map((q) => {
      const ids = new Map(q.options.map((o) => [o.id, newId()]));
      return {
        ...q,
        id: newId(),
        removing: false,
        options: q.options.map((o) => ({ ...o, id: ids.get(o.id), removing: false })),
        ...(q.expect ? { expect: ids.get(q.expect) ?? q.expect } : {}),
      };
    }),
  });

// The copies are made only once the Journal's id is known and the starters have come;
// without either nothing is copied, and the page works as it would with no starters.
// After Start over the copies are stamped with its step, which is recorded now, whole.
function seed(context, enqueue) {
  const starters = context.seeds ?? [];
  const over = context.restarting;
  const copies = context.journal ? starters.map((starter) => copyOf(starter, context.journal, context.newId)) : [];
  for (const copy of copies) commit(context, enqueue, over ? { ...copy, step: over.id } : copy);
  if (!over) return;
  context.restarting = null;
  enqueue.assign({ restarting: null });
  const fresh = copies.map((r) => ({ id: r.id, ...textOf(r) }));
  recordStep(context, enqueue, {
    id: over.id,
    label: "start over",
    undo: { kind: "evaluators", items: [...over.gone, ...fresh.map((r) => ({ id: r.id, deleted: true }))] },
    redo: { kind: "evaluators", items: [...over.gone.map(({ id, prior }) => ({ id, deleted: true, ...priorOf(prior) })), ...fresh.map((r) => ({ ...r, deleted: false }))] },
    notice: true,
  });
}

// How long the try page waits for the starters and the Journal before it shows the
// evaluators without them.
const SEED_WAIT_MS = 4000;

// The user moved an evaluator in the list (evaluator-list emits evaluator.moved, 4.3
// fifth rule): it takes a key between its new neighbours'. Every move is a step (12, Undo)
// whose Undo puts back the place it showed in.
function applyMove(context, event, enqueue) {
  const current = live(context, event.id);
  if (!current) return;
  const neighbour = (id) => {
    const r = id && id !== event.id ? live(context, id) : null;
    return r ? positionOf(r) : null;
  };
  const position = between(neighbour(event.after), neighbour(event.before));
  if (position === current.position) return;
  const added = context.added;
  if (added?.id === current.id && current.step === added.step) {
    place(context, enqueue, current, position, added.step);
    const r = context.evaluators.get(current.id);
    enqueue.emit({
      type: "step.recorded",
      id: added.step,
      owner: "evaluators",
      label: `add ${nameOf(r)}`,
      undo: added.before,
      redo: { kind: "evaluator", id: r.id, ...textOf(r), deleted: false },
    });
    return;
  }
  const step = context.mint();
  place(context, enqueue, current, position, step);
  recordStep(context, enqueue, {
    id: step,
    label: `move ${nameOf(current)}`,
    undo: { kind: "place", id: current.id, position: positionOf(current), ...priorOf(current.placeStep) },
    redo: { kind: "place", id: current.id, position, ...priorOf(current.placeStep) },
  });
}

// A place is last write wins (5): it bumps no version, so the list's remembered answers,
// kept by what an evaluator asks, stay; signed in it rides the outbox alone, or on the row
// of an edit not yet sent.
function place(context, enqueue, current, position, placeStep) {
  // A built-in evaluator not yet stored is written whole, so the server has a row to place.
  if (builtIn(current.id) && !visible(context.evaluators.get(current.id))) return commit(context, enqueue, { ...current, position, placeStep });
  // A move keeps what is stored, so an untouched bundled Thinking traps stays untouched.
  const r = { ...(current.id === TRAPS ? context.evaluators.get(TRAPS) : current), position, placeStep };
  context.evaluators.set(r.id, r);
  enqueue(() => context.store.put(r).catch(() => {}));
  if (context.userId != null) {
    const existing = context.outbox.get(r.id);
    const row = existing ? { ...existing, position } : { id: r.id, position };
    context.outbox.set(r.id, row);
    enqueue(() => context.store.outboxPut(row).catch(() => {}));
  }
  say(context, enqueue, r);
  if (context.userId != null) enqueue.raise({ type: "_drain" });
}

// The evaluator's own switch, from the list; each one is a step (12, Undo).
function applySwitch(context, { id, on }, enqueue) {
  const was = live(context, id);
  if (!was || was.on === on) return;
  const step = context.mint();
  commit(context, enqueue, { ...was, on, onStep: step });
  recordStep(context, enqueue, {
    id: step,
    label: `switch ${on ? "on" : "off"} ${nameOf(was)}`,
    undo: { kind: "on", id, on: was.on, ...priorOf(was.onStep) },
    redo: { kind: "on", id, on, ...priorOf(was.onStep) },
  });
}

// A mark left by the undo window of before makes a tombstone of an evaluator, and drops
// a question or an option from its evaluator.
function applySettle(context, { kind, id }, enqueue) {
  const marked = (x) => x.id === id && x.removing;
  const keep = (x) => !marked(x);
  for (const r of [...context.evaluators.values()].filter((x) => visible(x) && !builtIn(x.id))) {
    if (kind === "evaluator" && marked(r)) commit(context, enqueue, { ...r, removing: false, deleted: true });
    else if (kind === "question" && r.questions.some(marked)) commit(context, enqueue, { ...r, questions: r.questions.filter(keep) });
    else if (kind === "option" && r.questions.some((q) => q.options.some(marked)))
      commit(context, enqueue, { ...r, questions: r.questions.map((q) => ({ ...q, options: q.options.filter(keep) })) });
  }
}

// Start over on a try page (8), at once (trial.restarted): every evaluator here becomes
// a tombstone, uploaded like any delete, and _restart fetches the starters again and
// copies them in as on a first visit. The whole of it is one step (12, Undo), recorded
// once the copies are made (seed), whose Undo brings back what was there and deletes the
// copies. Off a try page it means nothing.
function startOver(context, enqueue) {
  if (!context.tryPage) return;
  const step = context.mint();
  const gone = [...context.evaluators.values()].filter((x) => visible(x) && !builtIn(x.id));
  for (const r of gone) commit(context, enqueue, { ...r, removing: false, deleted: true, step });
  context.restarting = { id: step, gone: gone.map((r) => ({ id: r.id, ...textOf(r), deleted: false, ...priorOf(r.step) })) };
  enqueue.assign({ restarting: context.restarting });
  enqueue.raise({ type: "_restart" });
}

// The user deleted an evaluator: in the list, the editor or the Evaluators tab
// (evaluator.discarded). It goes at once and is one step, shown with the short notice
// (12, Undo).
function applyDiscard(context, { id }, enqueue) {
  if (builtIn(id)) return;
  const r = live(context, id);
  if (!r) return;
  const step = context.mint();
  commit(context, enqueue, { ...r, removing: false, deleted: true, step });
  recordStep(context, enqueue, {
    id: step,
    label: `delete ${nameOf(r)}`,
    undo: { kind: "evaluator", id, ...textOf(r), deleted: false, ...priorOf(r.step) },
    redo: { kind: "evaluator", id, deleted: true, ...priorOf(r.step) },
    notice: true,
  });
}

// --- Steps (12, Undo) -------------------------------------------------------------------

// What a save writes back: the content a step restores.
const textOf = (r) => ({ name: r.name, description: r.description, questions: bare(r.questions) });

// `prior` is the step that wrote a record before this one, so an Undo leaves the record
// as that step left it and the step before can be undone next; a record no step of this
// browser wrote is left stamped with a mark of the step undone.
const priorOf = (step) => (step ? { prior: step } : {});
const priorStamp = (entry, step) => entry.prior ?? `^${step}`;

// What a step is about, as people read it after "Undo:".
const NAME_MAX = 40;
function nameOf(r) {
  const name = String(r?.name ?? "").trim();
  if (!name) return "an untitled evaluator";
  return `evaluator ${name.length > NAME_MAX ? `${name.slice(0, NAME_MAX).trimEnd()}…` : name}`;
}

// A new step ends any stretch of typing still open.
function recordStep(context, enqueue, step) {
  context.stretch = null;
  context.added = null;
  enqueue.assign({ stretch: null, added: null });
  enqueue.emit({ type: "step.recorded", owner: "evaluators", ...step });
}

// The text fields a save changed, by where they sit, or null when it changed more than
// text: a question or an option added, removed or moved, a kind, a switch, an icon or an
// expected answer. Only typing in one field may join a stretch.
function typedFields(was, next) {
  const fields = [];
  const text = (key, a, b) => a !== b && fields.push(key);
  text("name", was.name, next.name);
  text("description", was.description, next.description);
  const qa = bare(was.questions);
  const qb = bare(next.questions);
  if (qa.map((q) => q.id).join() !== qb.map((q) => q.id).join()) return null;
  for (const [i, a] of qa.entries()) {
    const b = qb[i];
    if (a.kind !== b.kind || a.on !== b.on || a.expect !== b.expect) return null;
    if (a.options.map((o) => `${o.id}:${o.icon ?? ""}`).join() !== b.options.map((o) => `${o.id}:${o.icon ?? ""}`).join()) return null;
    text(`${a.id}:text`, a.text, b.text);
    text(`${a.id}:yes`, a.yes, b.yes);
    text(`${a.id}:no`, a.no, b.no);
    for (const [j, o] of a.options.entries()) {
      text(`${o.id}:name`, o.name, b.options[j].name);
      text(`${o.id}:description`, o.description, b.options[j].description);
    }
  }
  return fields;
}

// The step a save makes. A save that only types on in the field the open stretch last
// wrote, while that stretch last wrote the evaluator, joins it: the same id, its undo kept
// by `undo`. A stretch ends when the editor says the user left the field (applySave), at
// any other change or at any other step. A new evaluator's undo deletes it again.
function textStep(context, was, next) {
  const blank = { name: "", description: "", questions: next.questions.map((q) => ({ ...q, text: "", yes: "", no: "", options: q.options.map((o) => ({ ...o, name: "", description: "" })) })) };
  const fields = typedFields(was ?? blank, next);
  const field = fields?.length === 1 ? fields[0] : null;
  const open = context.stretch;
  if (was && open && field && open.evaluator === was.id && open.field === field && was.step === open.id) return { ...open, joins: true };
  const before = was ? { kind: "evaluator", id: was.id, ...textOf(was), deleted: false, ...priorOf(was.step) } : { kind: "evaluator", id: next.id, deleted: true };
  const verb = !was ? "add" : next.questions.length < was.questions.length ? "remove a question from" : optionsOf(next) < optionsOf(was) ? "remove an option from" : "edit";
  return { id: context.mint(), evaluator: next.id, field, verb, before };
}
const optionsOf = (r) => r.questions.reduce((n, q) => n + q.options.length, 0);

function recordText(context, enqueue, step, r) {
  enqueue.emit({
    type: "step.recorded",
    id: step.id,
    owner: "evaluators",
    label: `${step.verb} ${nameOf(r)}`,
    undo: step.before,
    redo: { kind: "evaluator", id: r.id, ...textOf(r), deleted: false, ...priorOf(step.before.prior) },
  });
  // Only the add step itself may still take the list's move of the new evaluator.
  if (context.added && context.added.step !== step.id) {
    context.added = null;
    enqueue.assign({ added: null });
  }
  const { joins: _, ...open } = step;
  context.stretch = step.field ? open : null;
  enqueue.assign({ stretch: context.stretch });
}

// A record whose content a step left as it was still takes that step's stamp, so the next
// step can be checked against it.
function stamp(context, enqueue, current, stamps) {
  const r = { ...current, ...stamps };
  context.evaluators.set(r.id, r);
  enqueue(() => context.store.put(r).catch(() => {}));
}

// One evaluator's content and whether it is there, written back by a step: a tombstone
// comes back with a restore write (commit).
function writeBack(context, enqueue, current, entry, step) {
  if (entry.deleted === true) {
    if (visible(current)) commit(context, enqueue, { ...current, removing: false, deleted: true, step });
    else stamp(context, enqueue, current, { step });
    return;
  }
  const { deleted: _, ...kept } = current;
  commit(context, enqueue, { ...kept, name: str(entry.name), description: str(entry.description), questions: questionsOf(entry.questions), step });
}

// An Undo or Redo of one of this fact's steps. It is applied only while what it would
// reverse is as the step left it: the part of the evaluator it wrote was last written in
// this browser by that step. Anything written since, here, in another tab or on another
// device, refuses it.
function applyStep(context, event, enqueue) {
  if (event.owner !== "evaluators") return;
  context.stretch = null;
  context.added = null;
  enqueue.assign({ stretch: null, added: null });
  const settle = (outcome, reason) =>
    enqueue.emit({ type: "step.settled", id: event.id, owner: "evaluators", outcome, ...(reason ? { reason } : {}) });
  const p = event.payload ?? {};
  // An Undo expects the step's own stamp and leaves the one before it; a Redo the reverse.
  const undoing = event.type === "step.undone";
  const expected = (entry) => (undoing ? event.id : priorStamp(entry, event.id));
  const leaves = (entry) => (undoing ? priorStamp(entry, event.id) : event.id);
  const current = typeof p.id === "string" ? (builtIn(p.id) ? live(context, p.id) : context.evaluators.get(p.id)) : null;
  const wrote = (entry) => (entry.deleted === true || (typeof entry.name === "string" && Array.isArray(entry.questions)));
  if (p.kind === "evaluator" && current && wrote(p)) {
    if (current.step !== expected(p)) return settle("refused", "changed");
    writeBack(context, enqueue, current, p, leaves(p));
    return settle("applied");
  }
  if (p.kind === "evaluators" && Array.isArray(p.items)) {
    const records = p.items.map((n) => context.evaluators.get(n?.id));
    if (records.some((r, i) => !r || !wrote(p.items[i]) || r.step !== expected(p.items[i]))) return settle("refused", "changed");
    p.items.forEach((n, i) => writeBack(context, enqueue, records[i], n, leaves(n)));
    return settle("applied");
  }
  if (p.kind === "on" && visible(current) && typeof p.on === "boolean") {
    if (current.onStep !== expected(p)) return settle("refused", "changed");
    commit(context, enqueue, { ...current, on: p.on, onStep: leaves(p) });
    return settle("applied");
  }
  if (p.kind === "place" && visible(current) && isPosition(p.position)) {
    if (current.placeStep !== expected(p)) return settle("refused", "changed");
    if (p.position !== current.position) place(context, enqueue, current, p.position, leaves(p));
    else stamp(context, enqueue, current, { placeStep: leaves(p) });
    return settle("applied");
  }
  if (p.kind === "tick" && visible(current) && Array.isArray(p.starterFor)) {
    if (current.tickStep !== expected(p)) return settle("refused", "changed");
    commit(context, enqueue, { ...current, starterFor: pagesOf(p.starterFor), tickStep: leaves(p) });
    return settle("applied");
  }
  settle("refused", "changed");
}

// At load every mark left in this browser by the undo window of before settles, as that
// window running out would have.
function settleAll(context, enqueue) {
  const all = [...context.evaluators.values()].filter(visible);
  for (const r of all) {
    for (const q of r.questions) {
      for (const o of q.options) if (o.removing) applySettle(context, { kind: "option", id: o.id }, enqueue);
      if (q.removing) applySettle(context, { kind: "question", id: q.id }, enqueue);
    }
    if (r.removing) applySettle(context, { kind: "evaluator", id: r.id }, enqueue);
  }
}

// A query or gesture that arrived before the store loaded, replayed in order.
function flush(context, message, enqueue) {
  if (message.type === "list?") replyList(context, message.payload, message.reply);
  else if (message.type === "active?") replyActive(context, message.reply);
  else if (message.type === "evaluate?") replyEvaluate(context, message.payload, message.reply);
  else if (message.type === "evaluator.saved") applySave(context, message, enqueue);
  else if (message.type === "evaluator.switched") applySwitch(context, message, enqueue);
  else if (message.type === "evaluator.moved") applyMove(context, message, enqueue);
  else if (message.type === "starter.ticked") applyTick(context, message, enqueue);
  else if (message.type === "trial.restarted") startOver(context, enqueue);
  else if (message.type === "evaluator.discarded") applyDiscard(context, message, enqueue);
  else if (message.type === "step.undone" || message.type === "step.redone") applyStep(context, message, enqueue);
}

// A failed store answers what it can: no evaluators, and nothing to check with.
function unanswerable(message) {
  if (message.type === "list?" || message.type === "active?") message.reply({ evaluators: [] });
  else if (message.type === "evaluate?") message.reply({ error: "unavailable" });
}

const queue = assign({ queued: ({ context, event }) => [...context.queued, event] });
const QUEUED = Object.fromEntries(
  ["list?", "active?", "evaluate?", "evaluator.saved", "evaluator.switched", "evaluator.moved", "starter.ticked", "trial.restarted", "evaluator.discarded", "step.undone", "step.redone"].map((t) => [t, { actions: queue }]),
);

// A visitor on a try page (8) with nothing in this browser yet gets the page's
// starters. A signed-in account, a guest among them, sees the page as itself.
const seedable = (context, userId) =>
  Boolean(context.tryPage) &&
  userId == null &&
  context.evaluators.size === 0 &&
  context.outbox.size === 0 &&
  typeof context.api?.starters === "function";

// Who is signed in is known: leftover marks settle, a try page's copies are made when
// they were fetched, what waited is replayed in order, and a signed-in tab syncs.
function settle(context, enqueue, seeding = false) {
  settleAll(context, enqueue);
  learnValues(context, enqueue);
  if (seeding) {
    seed(context, enqueue);
    enqueue.assign({ seeds: null });
  }
  for (const message of context.queued) flush(context, message, enqueue);
  enqueue.assign({ queued: [] });
  if (context.userId) enqueue.raise({ type: "_sync", pull: true });
}

// The current values, so a switch or a move of Your values announces its questions; the
// list asks for its own. A values.changed that came first is newer, so it is kept.
function learnValues(context, enqueue) {
  if (typeof context.ask !== "function") return;
  enqueue(({ self }) =>
    Promise.resolve()
      .then(() => context.ask("values", "read", {}))
      .then(valuesOf, () => null)
      .then((values) => values && self.send({ type: "_values", values })),
  );
}

// The pause the network waits for after a change (5), so a run of edits drains once.
const SYNC_IDLE_MS = 2000;

// The browser changed account while this fact was not on the page (12): a copy kept for
// another account, with nothing of it left to upload, is emptied before it is read, so
// none of it is shown to the account now signed in or uploaded as its own. A copy marked
// to be added to the account (12, keep) is kept instead, and `keepFor` sends it.
// The copy is marked with the account it now follows, so the next account change finds it.
async function claim(store, ask, api) {
  const session = ask ? await ask("session", "read", {}).catch(() => null) : null;
  const userId = typeof session?.userId === "string" ? session.userId : null;
  if (!userId) return;
  const [kept, outbox, from] = await Promise.all([store.metaGet("userId"), store.outboxAll(), store.metaGet("adopt")]);
  if (kept && kept !== userId && outbox.length === 0 && !from) await store.empty();
  if (kept !== userId) await store.metaPut("userId", userId).catch(() => {});
  await keepFor(store, from, userId, api);
}

// The browser joined an account keeping this copy (12, keep). The account is asked for
// every evaluator it holds first: when it already holds one that is not deleted, this
// copy is emptied, outbox included, and the pull from 0 brings the account's. When it
// holds none, every evaluator is queued for it on the version it holds, which the server
// adopts on first insert, and the cursor goes back to 0. A tombstone is not sent: the
// account never had the record, so there is nothing to delete. The mark is cleared only once every row is stored in the outbox, so a reload midway
// sends the copy again (coalesced by id) rather than losing it; when the account cannot
// be asked (offline), the mark stays and the next load decides. A mark left by a change
// of account that was called off names the account still signed in, and is only cleared.
async function keepFor(store, from, userId, api) {
  if (!from) return;
  if (from !== userId) {
    let held;
    try {
      held = api ? await api.pull(0) : null;
    } catch {
      held = null;
    }
    if (!Array.isArray(held?.evaluators)) return;
    if (held.evaluators.some((r) => isId(r?.id) && !r.deleted)) {
      await store.empty();
      await store.metaPut("userId", userId);
    } else {
      const [records, outbox] = await Promise.all([store.all(), store.outboxAll()]);
      const queued = new Set(outbox.map((row) => row.id));
      for (const r of records.filter((r) => isId(r?.id)).map(record)) {
        if (r.deleted || queued.has(r.id)) continue;
        const row = outboxRow(r, r.version);
        if (isPosition(r.position)) row.position = r.position;
        await store.outboxPut(row);
      }
    }
    await store.metaPut("cursor", 0);
  }
  await store.metaPut("adopt", null);
}

export const machine = setup({
  guards: {
    syncable: ({ context }) => Boolean(context.userId) && context.api != null,
    needed: ({ context, event }) => Boolean(event.pull) || context.outbox.size > 0 || context.leaving,
    // The browser is changing account (12): empty the local copy once nothing is left
    // to upload.
    leftover: ({ context }) => context.leaving && context.outbox.size === 0,
    // Both have come: the starters, and the Journal's id unless there is nothing to copy.
    seedsIn: ({ context }) => context.seeds !== null && (context.seeds.length === 0 || context.journal !== null),
  },
  actors: {
    load: fromPromise(async ({ input }) => {
      const { store, ask, api } = input;
      // Which features are hidden (3.1), asked beside the store so no query is answered
      // before it is known; flags.changed is held for us until the reply lands.
      const flags = ask ? Promise.resolve().then(() => ask("flags", "read", {})).catch(() => null) : Promise.resolve(null);
      await claim(store, ask, api);
      const [evaluators, outbox, cursor, userId, hidden] = await Promise.all([
        store.all(),
        store.outboxAll(),
        store.metaGet("cursor"),
        store.metaGet("userId"),
        flags,
      ]);
      return { evaluators, outbox, cursor: cursor ?? 0, userId: userId ?? null, hidden: hiddenOf(hidden), flagged: Array.isArray(hidden?.hidden) };
    }),
    // Missing (a Node test) is treated as signed out, so the fact still works headless.
    session: fromPromise(({ input }) => (input.ask ? input.ask("session", "read", {}) : Promise.resolve({ userId: null }))),
    // The try page's starters from the server, which needs no account (8).
    starters: fromPromise(({ input }) => input.api.starters(input.page)),
    // The Journal is the book books marks written; it may come later, on book.changed.
    books: fromPromise(({ input }) => input.ask("books", "list", {})),
    // Empties the local copy in one transaction, outbox and cache together (12).
    // With keep (12) the copy stays and is marked, under the account it came from, to be
    // added to the account the browser joins after the reload.
    empty: fromPromise(({ input }) => (input.keep ? input.store.metaPut("adopt", input.from ?? true) : input.store.empty())),
    // One sync: drain the outbox in id order, then pull what changed since the cursor
    // when asked to. It returns a summary the machine applies; it never emits (4.3). A
    // network error stops it with what it had; 401 reports the session is gone.
    sync: fromPromise(async ({ input }) => {
      const { api, store, rows, cursor, pull } = input;
      const acks = [];
      for (const row of [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
        let result;
        try {
          result = await api.put(row);
        } catch {
          return { acks, networkError: true };
        }
        if (result.error === "unauthorized") return { acks, authFailed: true };
        // A move for an evaluator the server never had: nothing to place (applySync). Whether
        // the row was a delete tells an Undo that raced it from a delete made elsewhere.
        acks.push(row.deleted ? { ...result, sentDelete: true } : result);
        await store.outboxDelete(row.id).catch(() => {});
      }
      if (!pull) return { acks };
      let pulled;
      try {
        pulled = await api.pull(cursor);
      } catch {
        return { acks, networkError: true };
      }
      if (pulled.error === "unauthorized") return { acks, authFailed: true };
      return { acks, pulled: pulled.evaluators, newCursor: pulled.cursor };
    }),
  },
}).createMachine({
  id: "evaluators",
  meta: {
    description:
      "Owns the account's evaluators: an evaluator is a name, an optional description " +
      "of what it checks (shown under its name in the evaluator editor and read by the chat), and a list of questions, " +
      "each a yes / no question with what yes and no mean, or a pick-one question with its " +
      "options, each option with an optional icon its mark on a choice point line shows; a " +
      "question may name the answer expected (an option, or yes or no), kept across a switch " +
      "of kind and back, which a removed option takes with it; and it is switched on or off, which only the Evaluate box of a try page reads. Each question is switched on or off too: one " +
      "switched off is kept, with its wording, but not asked, and a question without the " +
      "switch counts as on. Each evaluator is stored with a book, as from before evaluators " +
      "belonged to the account, and one made now is stored with the Journal; the views list them all together. " +
      "`evaluators: list` answers one book's evaluators, " +
      "or every book's when no book is given, in their places in the list, each with when its content last " +
      "changed (`updatedAt`, absent on one kept from before it was recorded). A new evaluator starts switched on and " +
      "goes first in the list; an edit never moves an evaluator, and a move from the list " +
      "(`evaluator.moved`) puts it between its new neighbours, the same on every device. A " +
      "place is last write wins and changes no version. An evaluator from before places keeps " +
      "the order it had, oldest first, until it is moved. It works signed out, numbering versions " +
      "itself, and syncs to the account when signed in (section 5); signing in uploads every " +
      "evaluator with its history. The last write wins, so two devices never conflict, and a " +
      "deleted evaluator is kept as a tombstone, which always wins. Each save, switch, move, " +
      "delete and starter tick is a step Undo and Redo reverse (section 12); typing on in one " +
      "field (the name, the description, a question's text, what yes or no means, an option's " +
      "name or description) stays one step until the user leaves the field (`evaluator.saved` " +
      "with `left`) or anything else changes, and removing a question " +
      "or an option is a save of its own step. A new evaluator the list places where it was " +
      "started with o or O is added and placed in one step. A delete (`evaluator.discarded`) happens at once " +
      "and asks for the short notice; Undo brings the evaluator back with a restore write the " +
      "server accepts. A step is refused when what it would reverse was written since by anything " +
      "else, here, in another tab or on another device. A mark from the undo window of before, " +
      "left in this browser, ends at the next load. An evaluator reads what it is given: the " +
      "try page's Evaluate box asks the switched-on evaluators about a typed text, and " +
      "choice-point-checks asks the one chosen for a choice point box about each of its " +
      "lines, whether it is switched on or not. It also presents Your values, kept with the " +
      "Journal under a fixed id, built from the user's own values (`values: read`) the way books " +
      "presents the journal: one pick-one question per value, \"How does this action relate to the " +
      "value …?\" with the value's sentence when it has one, named after the value (`name`), answered Serves (expected), Goes " +
      "against or Unrelated, its answers shown as one mark (`combined`). With no values it has no " +
      "questions. `evaluators: list` with a day gives that day's values, without one today's, " +
      "and a change of the values (`values.changed`) announces it again. Only what the user sets " +
      "on it is stored, its switch and its place, as an ordinary row whose questions stay empty; " +
      "until then it is on and at the end of the list. It cannot be deleted, a save over it " +
      "changes nothing, and it is never a starter. On a page without the values fact, such as a " +
      "try page, it is not listed, nor while Values and Choice Points is hidden (`flags`) or " +
      "before `flags` answers; what is stored of it stays and comes back when the feature is " +
      "shown again. It also has Eisenhower built in, kept with the Journal under a fixed id, " +
      "with fixed ids for its two questions, by which matrices asks it where each task of an " +
      "Eisenhower Matrix goes: \"Is this task urgent?\" and \"Is this task important?\", yes / no " +
      "questions with what yes and no mean and no answer expected, and the description \"Decides " +
      "where a task goes in the Eisenhower Matrix.\" The user can reword its name, description " +
      "and questions and switch a question off, as for any evaluator. Nothing of it is stored " +
      "until the user changes something; from then on it is an ordinary row, whole. It cannot be " +
      "deleted and is never a starter. It is listed only while the Eisenhower Matrix is shown " +
      "(`flags`), not before `flags` answers and not on a try page; what is stored of it stays " +
      "and comes back when the feature is shown again. It also has Answers the prompt built in, " +
      "kept with the Journal under a fixed id, with a fixed id for its one question, by which " +
      "prompt-sheets asks whether each answer of a journal prompts sheet responds to its prompt: " +
      "\"Does the answer respond to what the prompt asks?\", a yes / no question whose yes is an " +
      "answer about what the prompt asks, an honest short answer such as \"I don't know\", " +
      "\"nothing today\" or \"not sure\" included, and whose no is an answer about something " +
      "else, with no answer expected. It is stored, reworded and kept from deletion and from " +
      "being a starter as Eisenhower is, and listed only while Journal prompts is shown " +
      "(`flags`), not before `flags` answers and not on a try page. It also has Thinking traps " +
      "built in, kept with the Journal under the fixed ids the Mac's bundled Thinking traps has " +
      "always had, by which thought-records asks which thinking trap a thought falls into: one " +
      "pick-one question, \"Which thinking trap, if any, does this thought fall into?\", with the " +
      "options the ten cognitive distortions of David Burns's Feeling Good, All-or-nothing " +
      "thinking, Overgeneralization, Mental filter, Disqualifying the positive, Jumping to " +
      "conclusions, Magnification or minimization, Emotional reasoning, Should statements, " +
      "Labeling and Personalization and blame, each with what it means and the brain icon, and No trap, with the check icon, " +
      "and no answer expected. It is stored, reworded and kept from deletion and from being a " +
      "starter as Eisenhower is, and listed only while Thought Record is shown (`flags`), not " +
      "before `flags` answers and not on a try page, except that once it is stored it is listed " +
      "whatever the feature, as the user's own are: so a Mac that holds the bundled row, with its " +
      "own spelling and switch, shows that row, once, and keeps its #thinking-traps checks while " +
      "Thought Record is held back. A row still exactly as the Mac apps 0.5.0 to 0.10.0 were given " +
      "it, six traps and switched off, was never changed by its user, so it shows the ten traps " +
      "with its own switch and place, and nothing is written until the user changes it; a row " +
      "changed in any way stays as its user left it. A change to it on a Mac that deleted the bundled row brings " +
      "it back with a restore write. Until moved, the built-in ones go at the end of the list: " +
      "Eisenhower, Answers the prompt, Your values, then Thinking traps. The admin ticks evaluators as starters for a try " +
      "page (`starterFor`, by the page's name); the server keeps a copy of the ticked ones for " +
      "visitors. On a try page, a visitor whose browser holds no evaluators yet gets a copy of " +
      "each of that page's starters before anything is listed, with new ids, switched on and " +
      "kept with the Journal; the copies are the visitor's own and upload with the rest once " +
      "the guest is made, and later changes by the admin do not reach them. Start over on a " +
      "try page (`trial.restarted`) at once deletes every evaluator in the browser and " +
      "copies the starters in again the same way, and the whole of it is one step, shown with the short notice, whose Undo " +
      "brings back what was there and deletes the copies. Your values has a fixed description. The chat " +
      "may use two of its queries as tools, each with its own switch in Settings under What the chat " +
      "may read: `evaluators: active` (\"Listing your evaluators\") lists every " +
      "evaluator of the account that has a question to ask, switched on or not, each with its description, " +
      "its switched-on questions, their options and the answer each expects by name; " +
      "`evaluators: evaluate` (\"Checking with an evaluator\") checks up to ten texts with one " +
      "of them, asking Jev (`llm: decide`) about one text at a time and, when Jev is " +
      "busy, waiting 1.5 seconds and asking again up to five times. Each text passes when every " +
      "expected answer was given, or, for Your values, when a value is served and none is gone against, as its mark is green only then. " +
      "An unknown evaluator, or one with nothing to ask, is refused, and an " +
      "error Jev gives, such as no key, is the reply. It costs what any use of Jev costs and " +
      "changes nothing.",
    kind: "fact",
    shape: "replicated",
    emits: ["evaluator.changed", "evaluator.deleted", "step.recorded", "step.settled"],
    owns: "the account's evaluators",
    steps: {
      "evaluator.saved": "step",
      "evaluator.switched": "step",
      "evaluator.moved": "step",
      "starter.ticked": "step",
      "trial.restarted": "step",
      "evaluator.discarded": "step",
    },
    asks: ["session: read", "books: list", "values: read", "llm: decide", "flags: read"],
  },
  context: ({ input }) => ({
    evaluators: new Map(),
    outbox: new Map(),
    store: input.store,
    api: input.api,
    ask: input.ask,
    now: input.now ?? (() => new Date().toISOString()),
    // How a busy text waits before it is asked again; a test passes its own clock.
    wait: input.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    // The try page this tab is on (8), by name, or null; and how a copy gets its ids.
    tryPage: input.tryPage ?? null,
    newId: input.newId,
    mint: input.mint ?? ulid,
    // The stretch of typing still open (12, Undo): { id, evaluator, field, verb, before }.
    stretch: null,
    // The evaluator just added, { id, step, before }, whose placing by the list joins its
    // add step: o and O are one gesture (12, Undo).
    added: null,
    // A Start over waiting for its copies, so its one step names them too.
    restarting: null,
    seeds: null,
    journal: null,
    // The current values (Your values' questions), null until the values fact is heard from.
    values: null,
    // The features `flags` reports hidden (3.1); null until it answers.
    hidden: null,
    // Whether `flags` itself answered or announced, rather than being absent from the page.
    flagged: false,
    userId: null,
    cursor: 0,
    queued: [],
    // The browser is changing account (12), from session.changed until it is over.
    leaving: false,
    // The browser joins the next account keeping this copy (12, keep).
    keep: false,
    resync: false,
    pull: false,
  }),
  initial: "loading",
  on: {
    // While loading, only whether the browser is leaving is kept (12); the rest of the
    // news is read from session once the store is loaded.
    "session.changed": {
      actions: assign({ leaving: ({ event }) => event.leaving === true, keep: ({ event }) => event.leaving === true && event.keep === true }),
    },
    // The Journal's id matters only while a try page copies its starters (seeding).
    "book.changed": { actions: () => {} },
    "book.deleted": { actions: () => {} },
    // Your values follows values.changed (4.3, fourth rule); before the store is loaded the
    // values are only kept, and announced once something asks.
    "values.changed": { actions: assign({ values: ({ event }) => valuesOf(event) ?? [] }) },
    // Values and Choice Points shown or hidden (3.1): Your values joins the lists again with
    // today's values, or leaves them; nothing of it is stored or deleted.
    "flags.changed": {
      actions: enqueueActions(({ context, event, enqueue }) => {
        const was = yoursHidden(context);
        const wasShown = eisenhowerShown(context);
        const promptWas = promptShown(context);
        const trapsWas = trapsListed(context);
        context.hidden = hiddenOf(event);
        context.flagged = true;
        enqueue.assign({ hidden: context.hidden, flagged: true });
        const shown = eisenhowerShown(context);
        if (shown && !wasShown) say(context, enqueue, eisenhower(context));
        if (wasShown && !shown) enqueue.emit({ type: "evaluator.deleted", id: EISENHOWER, book: JOURNAL });
        const promptNow = promptShown(context);
        if (promptNow && !promptWas) say(context, enqueue, answersPrompt(context));
        if (promptWas && !promptNow) enqueue.emit({ type: "evaluator.deleted", id: PROMPT, book: JOURNAL });
        const trapsNow = trapsListed(context);
        if (trapsNow && !trapsWas) say(context, enqueue, thinkingTraps(context));
        if (trapsWas && !trapsNow) enqueue.emit({ type: "evaluator.deleted", id: TRAPS, book: JOURNAL });
        const now = yoursHidden(context);
        if (was === now || typeof context.ask !== "function") return;
        if (now) enqueue.emit({ type: "evaluator.deleted", id: YOURS, book: JOURNAL });
        else
          enqueue(({ self }) =>
            Promise.resolve()
              .then(() => context.ask("values", "read", {}))
              .then(valuesOf, () => null)
              .then((values) => values && self.send({ type: "_shown", values })),
          );
      }),
    },
    _shown: {
      actions: enqueueActions(({ context, event, enqueue }) => {
        if (yoursHidden(context)) return;
        context.values = event.values;
        enqueue.assign({ values: event.values });
        say(context, enqueue, yours(context));
      }),
    },
  },
  states: {
    loading: {
      invoke: {
        src: "load",
        input: ({ context }) => ({ store: context.store, ask: context.ask, api: context.api }),
        onDone: {
          target: "checkingSession",
          actions: assign({
            evaluators: ({ event }) => new Map(event.output.evaluators.filter((r) => isId(r?.id)).map((r) => [r.id, record(r)])),
            outbox: ({ event }) => new Map(event.output.outbox.map((row) => [row.id, row])),
            cursor: ({ event }) => event.output.cursor,
            userId: ({ event }) => event.output.userId,
            hidden: ({ context, event }) => context.hidden ?? event.output.hidden,
            flagged: ({ context, event }) => context.flagged || event.output.flagged,
          }),
        },
        onError: {
          target: "failed",
          actions: enqueueActions(({ context, enqueue }) => {
            for (const message of context.queued) unanswerable(message);
            enqueue.assign({ queued: [] });
          }),
        },
      },
      on: QUEUED,
    },
    // The store is loaded; confirm who is signed in before settling and flushing, so a
    // change is made with the right signed-out or signed-in rule.
    checkingSession: {
      invoke: {
        src: "session",
        input: ({ context }) => ({ ask: context.ask }),
        onDone: [
          {
            guard: ({ context, event }) => seedable(context, event.output?.userId ?? null),
            target: "seeding",
            actions: assign({ userId: null }),
          },
          {
            target: "ready.idle",
            actions: enqueueActions(({ context, event, enqueue }) => {
              context.userId = event.output?.userId ?? null;
              enqueue.assign({ userId: context.userId });
              settle(context, enqueue);
            }),
          },
        ],
        onError: [
          { guard: ({ context }) => seedable(context, context.userId), target: "seeding" },
          { target: "ready.idle", actions: enqueueActions(({ context, enqueue }) => settle(context, enqueue)) },
        ],
      },
      on: QUEUED,
    },
    // A visitor on a try page (8) with nothing here yet: the page's starters and the
    // Journal's id are fetched while queries and gestures wait, so the first list
    // already holds the copies.
    seeding: {
      invoke: [
        {
          src: "starters",
          input: ({ context }) => ({ api: context.api, page: context.tryPage }),
          onDone: { actions: assign({ seeds: ({ event }) => (Array.isArray(event.output?.evaluators) ? event.output.evaluators : []) }) },
          onError: { actions: assign({ seeds: [] }) },
        },
        {
          src: "books",
          input: ({ context }) => ({ ask: context.ask }),
          onDone: {
            actions: assign({
              journal: ({ context, event }) =>
                (Array.isArray(event.output?.books) ? event.output.books.find((b) => b?.written === true)?.id : null) ?? context.journal,
            }),
          },
          onError: { actions: [] },
        },
      ],
      always: { guard: "seedsIn", target: "ready.idle", actions: enqueueActions(({ context, enqueue }) => settle(context, enqueue, true)) },
      after: { [SEED_WAIT_MS]: { target: "ready.idle", actions: enqueueActions(({ context, enqueue }) => settle(context, enqueue, true)) } },
      on: {
        ...QUEUED,
        "book.changed": { guard: ({ event }) => event.written === true, actions: assign({ journal: ({ event }) => event.id }) },
      },
    },
    ready: {
      initial: "idle",
      on: {
        "list?": { actions: ({ context, event }) => replyList(context, event.payload, event.reply) },
        "active?": { actions: ({ context, event }) => replyActive(context, event.reply) },
        "evaluate?": { actions: ({ context, event }) => replyEvaluate(context, event.payload, event.reply) },
        "evaluator.saved": { actions: enqueueActions(({ context, event, enqueue }) => applySave(context, event, enqueue)) },
        "evaluator.switched": { actions: enqueueActions(({ context, event, enqueue }) => applySwitch(context, event, enqueue)) },
        "evaluator.moved": { actions: enqueueActions(({ context, event, enqueue }) => applyMove(context, event, enqueue)) },
        "starter.ticked": { actions: enqueueActions(({ context, event, enqueue }) => applyTick(context, event, enqueue)) },
        "trial.restarted": { actions: enqueueActions(({ context, enqueue }) => startOver(context, enqueue)) },
        "evaluator.discarded": { actions: enqueueActions(({ context, event, enqueue }) => applyDiscard(context, event, enqueue)) },
        "step.undone": { actions: enqueueActions(({ context, event, enqueue }) => applyStep(context, event, enqueue)) },
        "step.redone": { actions: enqueueActions(({ context, event, enqueue }) => applyStep(context, event, enqueue)) },
        _restart: { target: "#evaluators.seeding", actions: assign({ seeds: null }) },
        // Every value counts toward its one mark, and with no values Your values has no
        // questions, so a line gets no values mark rather than a grey one.
        "values.changed": {
          actions: enqueueActions(({ context, event, enqueue }) => {
            context.values = valuesOf(event) ?? [];
            enqueue.assign({ values: context.values });
            say(context, enqueue, yours(context));
          }),
        },
        _values: { guard: ({ context }) => context.values === null, actions: assign({ values: ({ event }) => event.values }) },
        // Signing in enqueues the whole cache, tombstones included, so what was made
        // signed out becomes the account's (5); a different user resets the cursor.
        "session.changed": {
          actions: enqueueActions(({ context, event, enqueue }) => {
            // The browser is changing account (12): upload what is left, then empty the local
            // copy. Any other news ends it, and syncing goes on as before.
            if (event.leaving) {
              enqueue.assign({ leaving: true, keep: event.keep === true });
              enqueue.raise({ type: "_leave" });
              return;
            }
            if (context.leaving) enqueue.assign({ leaving: false, keep: false });
            // A keep called off (12): the copy stays this account's, so its mark goes.
            if (context.keep) enqueue(() => context.store.metaPut("adopt", null).catch(() => {}));
            const userId = event.userId;
            if (userId === context.userId) return;
            enqueue.assign({ userId });
            enqueue(() => context.store.metaPut("userId", userId).catch(() => {}));
            if (!userId) return;
            enqueue.assign({ cursor: 0 });
            enqueue(() => context.store.metaPut("cursor", 0).catch(() => {}));
            for (const r of context.evaluators.values()) {
              if (context.outbox.has(r.id)) continue;
              const row = outboxRow(r, r.version);
              if (isPosition(r.position)) row.position = r.position;
              context.outbox.set(r.id, row);
              enqueue(() => context.store.outboxPut(row).catch(() => {}));
            }
            enqueue.raise({ type: "_sync", pull: true });
          }),
        },
      },
      states: {
        // Leaving (12): what is left is uploaded at once, then the local copy is emptied.
        emptying: {
          invoke: {
            src: "empty",
            input: ({ context }) => ({ store: context.store, keep: context.keep, from: context.userId }),
            onDone: { target: "left" },
            onError: { target: "left" },
          },
        },
        // Emptied; a change made meanwhile is uploaded and emptied again. When the
        // change of account is called off, syncing goes on as before.
        left: {
          always: { guard: ({ context }) => !context.leaving, target: "idle" },
          on: {
            _drain: { guard: "syncable", target: "syncing" },
            _sync: { guard: "syncable", target: "syncing" },
            _leave: { guard: "syncable", target: "syncing" },
          },
        },
        idle: {
          always: { guard: "leftover", target: "emptying" },
          on: {
            _leave: { guard: "syncable", target: "syncing" },
            _drain: { guard: "syncable", target: "debouncing" },
            _sync: { guard: and(["syncable", "needed"]), target: "syncing" },
          },
        },
        // A _drain reenters, which restarts the window; a focus, sign-in or hidden tab
        // (_sync) does not wait.
        debouncing: {
          on: {
            _drain: { target: "debouncing", reenter: true },
            _leave: { guard: "syncable", target: "syncing" },
            _sync: { guard: and(["syncable", "needed"]), target: "syncing" },
          },
          after: {
            [SYNC_IDLE_MS]: [{ guard: "syncable", target: "syncing" }, { target: "idle" }],
          },
        },
        syncing: {
          entry: assign({ resync: false, pull: false }),
          invoke: {
            src: "sync",
            // pull comes from the triggering event: the entry assign above would wipe it.
            input: ({ context, event }) => ({
              api: context.api,
              store: context.store,
              rows: [...context.outbox.values()],
              cursor: context.cursor,
              pull: Boolean(event.pull) && !context.leaving,
            }),
            onDone: {
              target: "idle",
              actions: enqueueActions(({ context, event, enqueue }) => {
                applySync(context, event.output, enqueue);
                const { authFailed, networkError } = event.output;
                if (authFailed || networkError) return;
                if (context.resync) enqueue.raise({ type: "_sync", pull: context.pull });
                else if (context.outbox.size > 0) enqueue.raise({ type: "_drain" });
              }),
            },
            onError: { target: "idle" },
          },
          on: {
            _leave: { actions: assign({ resync: true }) },
            _sync: { actions: assign({ resync: true, pull: ({ context, event }) => context.pull || Boolean(event.pull) }) },
          },
        },
      },
    },
    failed: {
      on: {
        "list?": { actions: ({ event }) => unanswerable(event) },
        "active?": { actions: ({ event }) => unanswerable(event) },
        "evaluate?": { actions: ({ event }) => unanswerable(event) },
      },
    },
  },
});

// Adopt one record the server holds: its content and version. Announced as a change
// or, for a tombstone of an evaluator this tab was showing, as gone.
// `stamps` are the steps of this browser that wrote what the server now holds.
function adopt(context, server, enqueue, stamps = {}) {
  const held = context.evaluators.get(server.id);
  const r = record({ ...server, ...stamps });
  context.evaluators.set(r.id, r);
  enqueue(() => context.store.put(r).catch(() => {}));
  if (r.deleted) {
    if (visible(held)) enqueue.emit({ type: "evaluator.deleted", id: r.id, book: r.book });
  } else {
    say(context, enqueue, r);
  }
}

// Apply a sync's summary: adopt acknowledged and pulled records, advance the cursor, and
// drop the session on a 401.
function applySync(context, output, enqueue) {
  const { acks = [], pulled = [], newCursor, authFailed } = output;

  for (const ack of acks) {
    if (ack.missing) {
      context.outbox.delete(ack.id);
      continue;
    }
    const row = context.outbox.get(ack.id);
    const held = context.evaluators.get(ack.id);
    // The delete this browser sent was taken back by an Undo meanwhile: the restore write
    // queued since names the tombstone's version, and the evaluator stays.
    if (ack.deleted && ack.sentDelete && visible(held) && row?.restore) {
      const advanced = { ...row, baseVersion: ack.version };
      context.outbox.set(ack.id, advanced);
      enqueue(() => context.store.outboxPut(advanced).catch(() => {}));
      const r = { ...held, version: ack.version };
      context.evaluators.set(r.id, r);
      enqueue(() => context.store.put(r).catch(() => {}));
      continue;
    }
    // The server holds a tombstone (a delete always wins, 5): the evaluator is gone here too.
    if (ack.deleted) {
      context.outbox.delete(ack.id);
      enqueue(() => context.store.outboxDelete(ack.id).catch(() => {}));
      // This browser's own delete keeps the steps that wrote it; a delete made elsewhere
      // refuses them.
      adopt(context, ack, enqueue, ack.sentDelete && held?.deleted ? stampsOf(held) : {});
      continue;
    }
    // A newer edit made during the sync leaves a newer row, which stays pending on the
    // acknowledged version; otherwise the row is drained.
    const placed = row && (row.position === undefined || row.position === ack.position);
    const drained = row && placed && (!hasContent(row) || JSON.stringify(content(record(row))) === JSON.stringify(content(record(ack))));
    if (drained) {
      context.outbox.delete(ack.id);
      enqueue(() => context.store.outboxDelete(ack.id).catch(() => {}));
    } else if (row) {
      const advanced = { ...row, baseVersion: ack.version };
      context.outbox.set(ack.id, advanced);
      enqueue(() => context.store.outboxPut(advanced).catch(() => {}));
    }
    // Keep the latest local content (a mid-sync edit), take the server's version.
    const r = held ? { ...held, version: ack.version } : record(ack);
    context.evaluators.set(r.id, r);
    enqueue(() => context.store.put(r).catch(() => {}));
    if (visible(r)) say(context, enqueue, r);
  }

  for (const server of pulled) {
    const current = context.evaluators.get(server.id);
    if (current && server.version <= current.version) {
      // A move made elsewhere changes no version, so it is taken on its own, unless this
      // device moved the evaluator since and has not sent it yet (the later write, 5).
      const moving = context.outbox.get(server.id)?.position !== undefined;
      if (visible(current) && !server.deleted && !moving && isPosition(server.position) && server.position !== current.position) {
        // A place written elsewhere: a move this browser made can no longer be undone.
        const { placeStep: _, ...r } = { ...current, position: server.position };
        context.evaluators.set(r.id, r);
        enqueue(() => context.store.put(r).catch(() => {}));
        say(context, enqueue, r);
      }
      continue;
    }
    // A local tombstone whose delete is still to be sent is never revived; otherwise a live
    // copy at a higher version is a restore write made elsewhere (5). A local change not
    // yet sent is the later write, so it wins (last write wins) and is sent at the next drain.
    if (current && current.deleted && context.outbox.get(server.id)?.deleted) continue;
    if (context.outbox.has(server.id) && !server.deleted) continue;
    if (server.deleted && context.outbox.has(server.id)) {
      context.outbox.delete(server.id);
      enqueue(() => context.store.outboxDelete(server.id).catch(() => {}));
    }
    if (server.deleted && !current) {
      const r = record(server);
      context.evaluators.set(r.id, r);
      enqueue(() => context.store.put(r).catch(() => {}));
      continue;
    }
    adopt(context, server, enqueue);
  }

  if (newCursor !== undefined) {
    enqueue.assign({ cursor: newCursor });
    enqueue(() => context.store.metaPut("cursor", newCursor).catch(() => {}));
  }
  if (authFailed) {
    enqueue.assign({ userId: null });
    enqueue(() => context.store.metaPut("userId", null).catch(() => {}));
  }
}
