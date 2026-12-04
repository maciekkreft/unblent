import { setup, assign, emit, enqueueActions, fromPromise, spawnChild, stopChild } from "xstate";

// The view component that shows the client's values on a journal day (6.4). It owns only
// UI state — the day shown, that day's version as the fact last said it, whether the sheet
// is open, its drafts, and whether today's values are looked at in place — and points at one fact: it asks values: read for the shown day
// and follows values.changed after (4.3,
// fourth rule). The day comes from day.shown, so the rule for which day the journal shows
// stays in journal-entry. Writing leaves as values.saved, the whole list (4.3, third rule).
// It also asks settings: read for the "Vim keys" preference (12) and follows
// settings.changed; and value-checks: read and evaluators: list for Jev's marks, following
// values.checked, value-checks.changed, evaluator.changed and evaluator.deleted; and
// generators: results for Could be's suggestions, following generation.changed. The ask,
// the id minting, the clock, the throttle and the hash arrive through input, so the
// machine is importable in Node. Undo is `undo`'s and the values fact's (12, Undo): each
// save here is a step there, so nothing waits out an undo window.

export const FIELDS = ["name", "meaning"];

const pad = (n) => String(n).padStart(2, "0");

// The device's local date, as a journal day dates itself; the shown day until the
// journal page first says which day it shows.
export const dateOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// A day as the footer says it, "12 October" as the journal dates its pages, with the year
// only when it is not this one.
export function dayName(day, today) {
  const [y, m, d] = day.split("-").map(Number);
  const name = `${d} ${MONTHS[m - 1]}`;
  return today && today.slice(0, 4) === day.slice(0, 4) ? name : `${name} ${y}`;
}

// Each value's checked lines, by value id, as values.checked carries them.
const reportsOf = (values) => Object.fromEntries((Array.isArray(values) ? values : []).map((v) => [v.id, v.lines]));

const isDay = (v) => typeof v === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v);

// The values are written exactly while the day's own text is: the journal page says so
// in day.shown, until 2:00 the next night (13, Journal), and the values fact keeps the
// same day. Before it has said, only today's date is written on.
export const writable = (context) => context.dayWritable ?? context.day === dateOf(context.now());

// Your values is added to a day or taken off it only where the values fact accepts it:
// on today's page, by the same rule as a save.
export const placeable = (context) => writable(context);

// Whether the shown day shows the panel: as the fact says, and before it has, as a page
// without placements always did.
export const isPlaced = (context) => context.placed !== false;

const blank = (id) => ({ id, name: "", meaning: "" });
const copy = (values) => values.map((v) => ({ id: v.id, name: v.name, meaning: v.meaning }));

export const isEmpty = (v) => !v.name.trim() && !v.meaning.trim();

// What a save sends: every row with a name or a sentence, in the sheet's order.
export const savedValues = (drafts) => copy(drafts.filter((d) => !isEmpty(d)));

// `finished` names the rows the user has just left, of those saved, so their lines can be
// checked once they are written and not while they are typed.
const save = (enqueue, context, values, finished = []) => {
  if (!writable(context)) return;
  const left = finished.filter((id) => values.some((v) => v.id === id));
  enqueue.emit({ type: "values.saved", day: context.day, values, ...(left.length ? { finished: left } : {}) });
};

// The values the folded list shows: the sheet's own while it is open, otherwise the
// version the fact said.
export function shownValues(context) {
  const list = context.open && writable(context) ? context.drafts : (context.version?.values ?? []);
  return list.filter((v) => !isEmpty(v));
}

// What the footer says about when the shown version was written: nothing when that is
// today, where the sheet itself is what changed.
export function changedLine(context) {
  const day = context.version?.day;
  if (!day) return "";
  // A writable day is today's journal day, also past midnight.
  const today = writable(context) ? context.day : dateOf(context.now());
  return day === today ? "" : `Last changed ${dayName(day, today)}`;
}

// The open sheet follows a version from the fact only while nothing typed waits to be
// saved, so a change never overwrites what is on screen; an Undo or Redo arrives this way. Rows keep their order; a value the fact no longer has goes, unless it is an
// empty row the user has just added; a value new to the sheet joins at the end.
function merged(drafts, values) {
  const by = new Map(values.map((v) => [v.id, v]));
  const kept = drafts.filter((d) => by.has(d.id) || isEmpty(d)).map((d) => (by.has(d.id) ? { ...by.get(d.id) } : d));
  const ids = new Set(kept.map((d) => d.id));
  return [...kept, ...copy(values.filter((v) => !ids.has(v.id)))];
}

// A version for the shown day, or an earlier one newer than what is held, is the shown
// day's. Whether the values changed since only the fact can say, since a change can make an
// earlier version read as today's: it is asked again (recount).
// A change of whether the shown day shows the panel arrives as that day with the values in
// force on it, unchanged; the version it holds is kept, so its day stays when it was written
// (the values fact ignores a save that changes nothing, so equal values are no new version).
const follow = enqueueActions(({ context, event, enqueue }) => {
  if (!isDay(event.day) || !Array.isArray(event.values)) return;
  enqueue.stopChild("recount");
  enqueue.spawnChild("recount", { id: "recount", input: { ask: context.ask, day: context.day } });
  if (event.day === context.day && typeof event.placed === "boolean") enqueue.assign({ placed: event.placed });
  const version = context.version;
  if (!version || event.day > context.day) return;
  if (version.day && event.day < version.day) return;
  if (JSON.stringify(copy(event.values)) === JSON.stringify(version.values)) return;
  enqueue.assign({ version: { day: event.day, values: copy(event.values), changedSince: version.changedSince } });
  if (context.open && !context.dirty) enqueue.assign({ drafts: merged(context.drafts, event.values) });
});

const saveWaiting = enqueueActions(({ context, enqueue }) => {
  if (!context.dirty) return;
  save(enqueue, context, savedValues(context.drafts));
  enqueue.assign({ dirty: false });
});

// Leaving rows typed in since they were last left: the save names them as finished, even
// when the throttle already saved their text (the values fact ignores a save that changes
// nothing). Leaving any other row only saves what waits.
const leaveRows = (rows) =>
  enqueueActions(({ context, event, enqueue }) => {
    const left = rows({ context, event }).filter((id) => context.edited.includes(id));
    if (!left.length) {
      if (context.dirty) {
        save(enqueue, context, savedValues(context.drafts));
        enqueue.assign({ dirty: false });
      }
      return;
    }
    save(enqueue, context, savedValues(context.drafts), left);
    enqueue.assign({ dirty: false, edited: context.edited.filter((id) => !left.includes(id)) });
  });
const leaveAll = leaveRows(({ context }) => context.edited);

// --- Jev's marks ----------------------------------------------------------------------
// What value-checks announced is turned into marks here, so the view only draws them, as
// choice-point-cards does (copied, since components never import each other). The value
// line is checked by the evaluator Settings names for values, the example by the one it
// names for examples; every answer of a checked line is a mark.

// Which line of a value each box holds, and which setting names its evaluator.
const LINE_OF = { name: "value", meaning: "example" };
const SETTING_OF = { name: "values", meaning: "examples" };

// Why the check failed, in one plain sentence in the footer.
export const ERROR_SENTENCES = {
  "signed-out": "Could not check: sign in to have your values checked.",
  "no-key": "Could not check: add your Jev key in Settings.",
  "bad-key": "Could not check: your Jev key was refused. Check it in Settings.",
  "rate-limited": "Could not check: too many requests. It tries again at your next change.",
  overloaded: "Could not check: busy right now. It tries again at your next change.",
  busy: "Could not check: busy right now. It tries again at your next change.",
  invalid: "Could not check: the evaluator's questions could not be asked.",
  unavailable: "Could not check right now. It tries again at your next change.",
  "local-off": "Could not check: Ollama isn't running on this Mac. Open Ollama; it tries again at your next change.",
  "no-model": "Could not check: Kev isn't downloaded. In Terminal, run ollama pull kev:0.8b-mlx-bf16; it tries again at your next change.",
};

const questionOf = (evaluator, id) => evaluator?.questions?.find((q) => q.id === id);
const optionOf = (evaluator, id, option) => questionOf(evaluator, id)?.options?.find((o) => o.id === option);

// The answer a question expects, while it names one still offered; null when none is.
const expectOf = (q) => {
  const want = q?.expect;
  if (want === "yes" || want === "no") return q.kind === "pick" ? null : want;
  return q?.kind === "pick" && q.options?.some((o) => o.id === want && !o.removing) ? want : null;
};

const expectedName = (evaluator, id, option) => {
  if (option === "yes") return "Yes";
  if (option === "no") return "No";
  return optionOf(evaluator, id, option)?.name || "another answer";
};

// What a mark answers, said before its answer, as in choice-point-cards: the question's
// short name, else the evaluator's, so every hint has the one form "<what was checked>:
// <answer>".
const named = (x) => (typeof x === "string" && x.trim()) || null;
const aboutOf = (evaluator, id) => named(questionOf(evaluator, id)?.name) ?? named(evaluator?.name) ?? "Evaluator";

// How sure Jev is, as the mark's opacity: solid from 90% up, fading to a third at an even
// chance, so an unsure answer is seen as one without a number to read.
export const sureOf = (p) => Math.round((1 / 3 + (2 / 3) * Math.min(1, Math.max(0, (p - 0.5) / 0.4))) * 100) / 100;

// The marks of one checked line: a dot while Jev is checking, then one per answer, green
// when it is the answer its question expects, red when not, uncoloured when none is
// expected; its glyph is the icon the evaluator gives the option answered, else a warning
// for a red mark and a check for any other.
export function marksOf(line, evaluator) {
  if (!line) return [];
  if (line.status === "pending") return [{ pending: true }];
  if (line.status !== "done") return [];
  return line.answers.map((a) => {
    const expect = expectOf(questionOf(evaluator, a.question));
    const tone = expect == null ? "plain" : a.option === expect ? "right" : "wrong";
    return {
      question: a.question,
      name: a.name,
      about: aboutOf(evaluator, a.question),
      tone,
      icon: optionOf(evaluator, a.question, a.option)?.icon || (tone === "wrong" ? "warning" : "check"),
      expected: expect == null ? null : expectedName(evaluator, a.question, expect),
      sure: sureOf(a.p),
    };
  });
}

// The hint of one line's marks: each mark as "<what was checked>: <answer>", and for a red
// one the answer expected after a comma, so the dots part only the marks.
export function sayMarks(marks) {
  if (!marks.length) return null;
  if (marks[0].pending) return "Checking…";
  return marks.map((m) => `${m.about}: ${m.name}${m.tone === "wrong" && m.expected ? `, you expect ${m.expected}` : ""}`).join(" · ");
}

// The checked lines of one box of a value, each with its marks, for the view to put at the
// end of the line of the same text; a line edited since it was checked matches none.
export function boxMarks(context, id, field) {
  const { checks } = context;
  const evaluatorId = checks.settings?.[SETTING_OF[field]];
  if (!evaluatorId) return [];
  const evaluator = context.evaluators.find((e) => e.id === evaluatorId);
  return (checks.reports[id] ?? [])
    .filter((l) => l.line === LINE_OF[field])
    .map((l) => ({ text: l.text, marks: marksOf(l, evaluator) }))
    .filter((l) => l.marks.length);
}

// The marks a box of a value shows for its text now.
export const marksFor = (context, value, field) => boxMarks(context, value.id, field).find((l) => l.text === value[field])?.marks ?? [];

// Whether the folded list warns beside a value: a line of it as written now has a red mark.
export const warned = (context, value) => FIELDS.some((f) => marksFor(context, value, f).some((m) => m.tone === "wrong"));

// The values the sheet shows now: what is being looked at, the drafts, or the version.
const onScreen = (context) => context.viewing?.values ?? (context.open ? context.drafts : (context.version?.values ?? []));

// The footer's status line: the hint of the mark the pointer is over, the mark last tapped,
// or the line the text cursor is on, in that order; otherwise why Jev could not check.
export function statusOf(context) {
  const values = onScreen(context);
  for (const at of [context.pointed.hover, context.pointed.tap, context.pointed.cursor]) {
    const value = at && values.find((v) => v.id === at.id);
    if (!value || value[at.field] !== at.text) continue;
    const said = sayMarks(marksFor(context, value, at.field));
    if (said) return said;
  }
  return ERROR_SENTENCES[context.checks.error] ?? "";
}

const POINTS = new Set(["hover", "tap", "cursor"]);

// The keyboard goes back to the row under the sheets (4.3, one view instructing another).
const handBack = ({ context }) => context.send?.("sheet-picker", "focus", {});

// An add that arrived during the load acts now that the day is in. + Add sheet is pressed and
// its list closed by then, so a lost add would leave the keyboard with nothing.
const addNow = enqueueActions(({ context, enqueue }) => {
  if (!context.addWaiting) return;
  enqueue.assign({ addWaiting: false });
  enqueue.raise({ type: "add" });
});

// No load, so no sheet: the keyboard goes back where the user pressed.
const addRefused = enqueueActions(({ context, enqueue }) => {
  if (!context.addWaiting) return;
  enqueue.assign({ addWaiting: false });
  enqueue(handBack);
});

// --- Could be --------------------------------------------------------------------------
// The generator Could be (generators, value-suggestion) writes one value for each of
// today's values whose value line Jev answered with a red mark. A suggestion is shown only
// while it was made from what the row says now: its result's source is the SHA-256 of the
// same compact JSON the generator hashes, worked out here from the row and the report.

const SUGGESTER = "value-suggestion";

// What the generator reads for a value, keys in its order, or null when the value line as
// written now is not answered with a red mark.
export function sourceOf(context, value) {
  const line = (context.checks.reports[value.id] ?? []).find((l) => l.line === "value");
  if (!line || line.status !== "done" || line.text !== value.name || !line.unexpected?.length) return null;
  return { value: value.name, example: value.meaning, reads: line.unexpected.join(", ") };
}

// A suggestion as Use puts it in the value line: trimmed, without a closing full stop.
export const cleaned = (text) => text.trim().replace(/[.\s]+$/, "");

// The suggestion to show under a value line, or null.
export function suggestionFor(context, value) {
  const source = sourceOf(context, value);
  const result = source && context.suggestions[value.id];
  if (!result || context.hashes[JSON.stringify(source)] !== result.source) return null;
  return cleaned(result.text) || null;
}

const summaryOf = (r) => ({ text: r.text, source: r.source, version: r.version });

// The hash of every source on screen that has none yet, sent back as _hashed.
const hashSources = enqueueActions(({ context, enqueue }) => {
  const hashes = { ...context.hashes };
  let asked = false;
  for (const v of context.open ? context.drafts : (context.version?.values ?? [])) {
    const source = sourceOf(context, v);
    const text = source && JSON.stringify(source);
    if (!text || text in hashes) continue;
    hashes[text] = null;
    asked = true;
    enqueue(({ self }) => Promise.resolve(context.sha256(text)).then((hex) => self.send({ type: "_hashed", text, hex }), () => {}));
  }
  if (asked) enqueue.assign({ hashes });
});

// SHA-256 hex of the UTF-8 of a text, through Web Crypto, which the browser and Node both
// have.
async function sha256(text) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Use puts `name` in a value line and saves the row as finished, so Jev checks the line
// as it now reads; that save is one step, which Undo takes back.
function rename(enqueue, context, id, name) {
  const drafts = context.drafts.map((d) => (d.id === id ? { ...d, name } : d));
  enqueue.assign({ drafts, dirty: false, edited: context.edited.filter((e) => e !== id) });
  save(enqueue, context, savedValues(drafts), [id]);
}

// --- Reordering ------------------------------------------------------------------------

// The drafts with one row moved to stand at index `to`.
export function moved(drafts, id, to) {
  const from = drafts.findIndex((d) => d.id === id);
  if (from < 0) return drafts;
  const rest = drafts.filter((d) => d.id !== id);
  const at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), drafts[from], ...rest.slice(at)];
}

// The keys of a row that has the keyboard (12, "Vim keys"): `afterG` and `afterD` are
// whether a g or a d was pressed just before; "g" and "d" alone wait for their second.
const plainKey = (e) => !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing;
export function rowKey(e, { afterG = false, afterD = false } = {}) {
  if (!plainKey(e)) return null;
  if (e.key === "g") return afterG ? "first" : "g";
  if (e.key === "d") return afterD ? "cut" : "d";
  return (
    {
      ArrowDown: "down",
      j: "down",
      ArrowUp: "up",
      k: "up",
      G: "last",
      Enter: "edit",
      i: "edit",
      p: "below",
      P: "above",
      u: "undo",
      o: "add-below",
      O: "add-above",
      Escape: "escape",
    }[e.key] ?? null
  );
}

const opened = ({ context }) => context.open;
const held = (context, id) => context.drafts.some((d) => d.id === id);

const typable = ({ context, event }) =>
  context.open && writable(context) && held(context, event.id) && FIELDS.includes(event.field) && typeof event.value === "string";

// A box holds one line: a line break typed or pasted becomes a space.
const edit = assign(({ context, event }) => ({
  drafts: context.drafts.map((d) => (d.id === event.id ? { ...d, [event.field]: event.value.replace(/\s*\n+\s*/g, " ") } : d)),
  dirty: true,
  edited: context.edited.includes(event.id) ? context.edited : [...context.edited, event.id],
}));

// A row of today's open sheet can be moved.
const movable = (context, id) => context.open && writable(context) && held(context, id);

function reorderNow(enqueue, context, id, to) {
  const drafts = moved(context.drafts, id, to);
  enqueue.assign({ drafts, dirty: false });
  save(enqueue, context, savedValues(drafts));
}
const reorder = (where) =>
  enqueueActions(({ context, event, enqueue }) => {
    const { id, to } = where({ context, event });
    reorderNow(enqueue, context, id, to);
  });

// Opening shows the shown day's version; today with none yet opens on one empty row.
const openSheet = assign(({ context }) => {
  const values = copy(context.version?.values ?? []);
  return { open: true, drafts: values.length || !writable(context) ? values : [blank(context.mint())], viewing: null };
});

// Folding saves what was typed.
const fold = enqueueActions(({ enqueue }) => {
  enqueue(leaveAll);
  enqueue.assign({ open: false, drafts: [], edited: [], viewing: null, cut: null, pointed: { hover: null, tap: null, cursor: null } });
  enqueue.stopChild("lookup");
});

const unplace = enqueueActions(({ context, enqueue }) => {
  enqueue.emit({ type: "values.placed", day: context.day, placed: false });
  enqueue.assign({ placed: false });
});

export const machine = setup({
  actors: {
    // The shown day's version.
    load: fromPromise(({ input }) => input.ask("values", "read", { day: input.day }).then((read) => ({ read }))),
    // After a change: whether the shown day's values changed since, for the day asked about;
    // the day rides along so a reply for a day left meanwhile is dropped.
    recount: fromPromise(({ input }) => input.ask("values", "read", { day: input.day }).then((read) => ({ day: input.day, read }))),
    // The day's checks, and the evaluators, each asked on its own so each reply is kept
    // the moment it lands, before the events it holds back (4.2). The day rides along so a
    // reply for a day left meanwhile is dropped. On a page without value-checks the reply
    // is no-answerer and no line is marked.
    checks: fromPromise(({ input }) =>
      input.ask("value-checks", "read", { day: input.day }).then((reply) => ({ day: input.day, reply })),
    ),
    evaluators: fromPromise(({ input }) =>
      input.ask("evaluators", "list", { day: input.day }).then((reply) => ({ day: input.day, reply })),
    ),
    // Could be's suggestions, every one kept; on a page without generators the reply is
    // no-answerer and nothing is suggested.
    suggestions: fromPromise(({ input }) => input.ask("generators", "results", { generator: SUGGESTER })),
    // On a page without a settings fact the ask replies no-answerer and Vim stays off.
    settings: fromPromise(({ input }) => input.ask("settings", "read", {})),
    // Today's values looked at in place from an earlier day (Changed since).
    lookup: fromPromise(({ input }) => input.ask("values", "read", {}).then((reply) => ({ day: input.day, reply }))),
  },
  delays: {
    throttle: ({ context }) => context.throttleMs,
  },
}).createMachine({
  id: "values-sheet",
  meta: {
    description:
      "Shows the client's values on the journal days the user added them to, under the day's " +
      "text and above the choice points, in a section headed \"Your values\": folded, a " +
      "read-only list of every value on its own line with its example under it in smaller " +
      "type, whole however long; pressing it, anywhere on the folded section, opens the " +
      "sheet, as a folded choice point opens. Whether a day shows the panel is the values fact's (values: " +
      "read's placed, and values.changed after, also from another device); a day without it " +
      "shows nothing, takes no room and takes no keyboard. The add command, from Your values " +
      "under + Add sheet, adds the panel to a day that can be written " +
      "(values.placed) and shows the folded list with the keyboard on it, or, with no values " +
      "written yet, opens the sheet; the open sheet's Remove from this day folds it and " +
      "takes it off the day again, leaving the values untouched, so + Add sheet brings it back, " +
      "and Done on an added panel with no values takes it off too. After a key, going this way " +
      "puts the keyboard on the + Add sheet row; after a press nothing moves. An earlier day " +
      "shows the panel, read only, only if it was added on that day. Open, each value is a row of its name " +
      "and an optional example of living it, with a New value row after them; with " +
      "no values yet today's added panel shows a muted Write your values row, and an earlier " +
      "day with none shows nothing. The boxes take Vim's keys when Vim keys is on, where p pastes " +
      "text or a link copied in the reader with Vim keys, its paragraphs joined into the " +
      "box's one line; Enter or Tab " +
      "moves on to the next box. A day shows the values as they stood on that day. They are " +
      "written exactly while the day's own text is, as the journal page says from day.shown: " +
      "until 2:00 the next night, when the journal's day ends. On an earlier " +
      "day the sheet is read only, with Close instead of Done, and says Changed since · see " +
      "today's when the values changed after that day, which shows the current values in " +
      "place, read only, with Back. Done, or Escape, folds the sheet; with Vim keys on, the " +
      "first Escape in a box leaves insert mode and the next puts the keyboard on the row. A row's x is greyed, " +
      "with the hint to clear the value and its example first, until both are empty, and then " +
      "removes the empty row at once. A value removed with Vim keys is gone from today's " +
      "version at once, and earlier days keep theirs; every change here is a step that Undo " +
      "in the top bar takes back, and a removal shows the short notice with Undo. A row whose name and sentence are " +
      "both empty is not saved. The footer says when the shown version was written (Last " +
      "changed 12 October), and nothing when it was written today; earlier versions are not " +
      "listed. Whether Changed since is offered is the values fact's to " +
      "say, and is asked again after every change. " +
      "What is written is saved a short time into typing and at once when a box loses focus " +
      "or the sheet folds; a save made as the user leaves a row they typed in (Enter or Tab " +
      "on to the next row, the box losing focus, or Done) names that row as finished, so its " +
      "lines are checked then and not while they are typed. When the page hands it the keyboard, it lands on the folded list, " +
      "the Write your values row, or, open, on the first box, or on a button when the " +
      "sheet is only read; with Vim keys on, an open sheet handed the keyboard from the text " +
      "above or the choice points below takes it on its first row or its last. When Settings names an evaluator to check the values or the " +
      "examples, and a decider can answer (a Jev key, or Kev on the Mac), the marks stand at the right end of " +
      "a line the user has finished, inside its box: a pulsing dot while Jev is checking, " +
      "then a mark per answer, green when it is the answer the evaluator's question expects, " +
      "red when not, uncoloured when it expects none, solid when Jev is sure and faded when " +
      "it is not, with the icon the evaluator gives the option answered, or a check, or a " +
      "warning for a red one. A line edited since it was checked has no mark until it is " +
      "checked again. A mark's hint has the same form as on a choice point: what was checked " +
      "(the question's short name, else the evaluator's name), a colon, then the answer, and " +
      "for a red mark the expected one (\"Is it a value?: A goal, you expect A way of acting\"). " +
      "It is said in a status line in the footer while the pointer is over a mark, after a " +
      "mark is tapped until something else is pressed, or while the text cursor is in a " +
      "checked line; otherwise the status line says why Jev could not check, or nothing. A " +
      "read-only row, on an earlier day, shows its marks after " +
      "the text. The folded list shows a red warning beside a value whose value or example " +
      "has a red mark. Today's values can be put in another order: each row has up and down " +
      "buttons, shown while the pointer or the keyboard is on the row and always on a phone, " +
      "and Alt+Up or Alt+Down in a box moves its row and keeps the cursor where it was; the " +
      "opposite move undoes one. With Vim keys on, Escape in a box in normal mode puts the " +
      "keyboard on the row; there j, k or the arrow keys, gg and G move between rows, and j " +
      "on the last row or k on the first moves on to the page around the sheet, Enter " +
      "or i goes back into the value, o and O add a value below or above, and Escape folds " +
      "the sheet; dd cuts the row, shown greyed as Cut, p puts it below the row the keyboard " +
      "is on and P above, u on the cut row puts it back, and u anywhere else is the top bar's " +
      "Undo; Escape while a row is cut removes it at once. A move is saved " +
      "with the order and asks Jev nothing. On today's sheet, under the example of a value whose " +
      "line Jev answered with a red mark, a muted line says Could be and the value the generator Could be " +
      "suggested (`generators: results` and generation.changed), with Use; it shows only while " +
      "the suggestion was made from the value, its example and the red answers as they are now. " +
      "Use puts the suggestion in the value line, trimmed and without a closing full stop, " +
      "keeps the example, and saves the row as finished, so Jev checks the new value; Undo " +
      "puts the old value back. Earlier days show no suggestion.",
    kind: "view",
    emits: ["values.saved", "values.placed"],
    asks: ["values: read", "settings: read", "value-checks: read", "evaluators: list", "generators: results"],
    sends: ["sheet-picker: focus"],
    attributes: [],
  },
  context: ({ input }) => ({
    ask: input.ask,
    send: input.send,
    // Counts each add, so the view knows to give the panel the keyboard: a command has no
    // reply, and the view is not who sent it.
    landing: 0,
    // Whether an add arrived while the day was still loading; it acts once the day is in.
    addWaiting: false,
    // Puts text copied in the reader in Vim's unnamed register, so p pastes it.
    pushRegister: input.pushRegister,
    mint: input.mint,
    now: input.now,
    throttleMs: input.throttleMs ?? 400,
    day: dateOf(input.now()),
    // Whether the journal page says the shown day can be written; null until it has.
    dayWritable: null,
    // The shown day's version as the fact last said it: { day, values, changedSince },
    // null until the reply lands.
    version: null,
    // Whether the shown day shows Your values, as the fact last said it; null until it has.
    placed: null,
    // Changes that arrived before the starting picture, applied after it.
    early: [],
    open: false,
    drafts: [],
    dirty: false,
    // The ids of the rows typed in since the user last left them (values.saved's finished).
    edited: [],
    // Today's values looked at in place from an earlier day: { day, values }.
    viewing: null,
    vimKeys: false,
    // What value-checks last said for the shown day: the settings, each value's checked
    // lines, and why the last check failed; and the evaluators, for what each answer means.
    checks: { settings: null, reports: {}, error: null },
    evaluators: [],
    // The line whose answers the status line says, by how it was pointed at: each
    // { id, field, text } or null.
    pointed: { hover: null, tap: null, cursor: null },
    // The id of the row cut with dd, waiting for p or P.
    cut: null,
    // Could be: its results by value id ({ text, source, version }), and the hash of each
    // source worked out so far (null while it is being worked out).
    suggestions: {},
    hashes: {},
    sha256: input.sha256 ?? sha256,
  }),
  // Beside the states, so the preference arrives whatever the sheet is doing; a
  // settings.changed that races it is held until the reply lands (4.2).
  invoke: {
    src: "settings",
    input: ({ context }) => ({ ask: context.ask }),
    onDone: { actions: assign({ vimKeys: ({ event }) => event.output?.vimKeys === true }) },
    onError: { actions: [] },
  },
  entry: [
    spawnChild("checks", { id: "checks", input: ({ context }) => ({ ask: context.ask, day: context.day }) }),
    spawnChild("evaluators", { id: "evaluators", input: ({ context }) => ({ ask: context.ask, day: context.day }) }),
    spawnChild("suggestions", { id: "suggestions", input: ({ context }) => ({ ask: context.ask }) }),
  ],
  initial: "loading",
  on: {
    "xstate.done.actor.checks": {
      guard: ({ context, event }) => event.output?.day === context.day && Array.isArray(event.output.reply?.values),
      actions: [
        assign({ checks: ({ event }) => ({ settings: event.output.reply.settings, reports: reportsOf(event.output.reply.values), error: null }) }),
        hashSources,
      ],
    },
    // A result announced while the ask was open is held until the reply lands (4.2), so
    // the reply never overwrites a newer one.
    "xstate.done.actor.suggestions": {
      guard: ({ event }) => Array.isArray(event.output?.results),
      actions: [
        assign({
          suggestions: ({ context, event }) => {
            const out = { ...context.suggestions };
            for (const r of event.output.results) if (r.generator === SUGGESTER && !(out[r.item]?.version > r.version)) out[r.item] = summaryOf(r);
            return out;
          },
        }),
        hashSources,
      ],
    },
    "generation.changed": {
      guard: ({ context, event }) => event.result?.generator === SUGGESTER && !(context.suggestions[event.result.item]?.version > event.result.version),
      actions: [assign({ suggestions: ({ context, event }) => ({ ...context.suggestions, [event.result.item]: summaryOf(event.result) }) }), hashSources],
    },
    _hashed: { actions: assign({ hashes: ({ context, event }) => ({ ...context.hashes, [event.text]: event.hex }) }) },
    "xstate.done.actor.evaluators": {
      guard: ({ context, event }) => event.output?.day === context.day && Array.isArray(event.output.reply?.evaluators),
      actions: assign({ evaluators: ({ event }) => event.output.reply.evaluators }),
    },
    "values.checked": {
      guard: ({ context, event }) => event.day === context.day,
      actions: [assign({ checks: ({ context, event }) => ({ ...context.checks, reports: reportsOf(event.values), error: event.error ?? null }) }), hashSources],
    },
    "value-checks.changed": { actions: assign({ checks: ({ context, event }) => ({ ...context.checks, settings: event.settings }) }) },
    "evaluator.changed": {
      actions: assign({ evaluators: ({ context, event }) => [...context.evaluators.filter((e) => e.id !== event.evaluator.id), event.evaluator] }),
    },
    "evaluator.deleted": { actions: assign({ evaluators: ({ context, event }) => context.evaluators.filter((e) => e.id !== event.id) }) },
    // The view says which line the pointer is over, which mark was tapped, and which line
    // the text cursor is on; a null field clears that one.
    _point: {
      guard: ({ event }) => POINTS.has(event.source),
      actions: assign({
        pointed: ({ context, event }) => ({
          ...context.pointed,
          [event.source]:
            FIELDS.includes(event.field) && typeof event.text === "string" && typeof event.id === "string"
              ? { id: event.id, field: event.field, text: event.text }
              : null,
        }),
      }),
    },
    // Text or a link copied in the reader: Vim's p reads Vim's own register, not the
    // system clipboard, so it goes there too, as copied; the box makes it one line (edit).
    "text.copied": { actions: ({ context, event }) => context.pushRegister?.(event.text) },
    "link.copied": { actions: ({ context, event }) => context.pushRegister?.(event.text) },
    // What held the keyboard went: the row after the sheets is its natural place (4.3, one view
    // instructing another).
    _handBack: { actions: handBack },
    "settings.changed": { actions: assign({ vimKeys: ({ event }) => event.vimKeys === true }) },
    // Moving to another day settles the sheet and asks for the new day's version. The
    // same day saying it can no longer be written saves what was typed while it could.
    "day.shown": [
      {
        guard: ({ context, event }) => isDay(event.day) && event.day !== context.day,
        target: ".loading",
        actions: [
          leaveAll,
          stopChild("lookup"),
          stopChild("recount"),
          assign(({ context, event }) => ({
            day: event.day,
            dayWritable: typeof event.writable === "boolean" ? event.writable : null,
            addWaiting: false,
            version: null,
            placed: null,
            early: [],
            open: false,
            drafts: [],
            dirty: false,
            edited: [],
            viewing: null,
            checks: { settings: context.checks.settings, reports: {}, error: null },
            pointed: { hover: null, tap: null, cursor: null },
            cut: null,
          })),
          stopChild("checks"),
          spawnChild("checks", { id: "checks", input: ({ context }) => ({ ask: context.ask, day: context.day }) }),
          stopChild("evaluators"),
          spawnChild("evaluators", { id: "evaluators", input: ({ context }) => ({ ask: context.ask, day: context.day }) }),
        ],
      },
      {
        guard: ({ event }) => isDay(event.day),
        actions: [saveWaiting, assign({ dayWritable: ({ event }) => (typeof event.writable === "boolean" ? event.writable : null) })],
      },
    ],
    "xstate.done.actor.recount": {
      guard: ({ context, event }) => event.output?.day === context.day && context.version != null,
      actions: assign(({ context, event }) => {
        const { read } = event.output;
        return {
          version: typeof read?.changedSince === "boolean" ? { ...context.version, changedSince: read.changedSince } : context.version,
          placed: typeof read?.placed === "boolean" ? read.placed : context.placed,
        };
      }),
    },
    "xstate.done.actor.lookup": {
      guard: ({ context, event }) => event.output?.day === context.day && Array.isArray(event.output.reply?.values),
      actions: assign({
        viewing: ({ event }) => ({ day: event.output.reply.day, values: copy(event.output.reply.values) }),
      }),
    },
  },
  states: {
    // A change the fact makes meanwhile is held for these asks and arrives once their
    // replies have landed (4.2); one let through between the two replies waits in `early`.
    loading: {
      invoke: {
        src: "load",
        input: ({ context }) => ({ ask: context.ask, day: context.day }),
        onDone: [
          {
            guard: ({ event }) => Array.isArray(event.output?.read?.values),
            target: "ready",
            actions: [
              assign(({ event }) => {
                const { read } = event.output;
                return {
                  version: { day: read.day, values: copy(read.values), changedSince: read.changedSince === true },
                  placed: read.placed !== false,
                };
              }),
              enqueueActions(({ context, enqueue }) => {
                for (const e of context.early) enqueue.raise(e);
                enqueue.assign({ early: [] });
              }),
              hashSources,
              addNow,
            ],
          },
          // The fact could not answer: an honest failure rather than no values.
          { target: "failed", actions: addRefused },
        ],
        onError: { target: "failed", actions: addRefused },
      },
      on: {
        "values.changed": { actions: assign({ early: ({ context, event }) => [...context.early, event] }) },
        add: { actions: assign({ addWaiting: true }) },
      },
    },
    ready: {
      initial: "idle",
      on: {
        "values.changed": { actions: [follow, hashSources] },
        _open: {
          guard: ({ context }) => !context.open && isPlaced(context),
          actions: openSheet,
        },
        // Adding puts the panel on today's page, folded so the values are read before they are
        // edited; with none written yet there is nothing to read, so it opens. On a day that
        // already shows it, nothing changes but where the keyboard is.
        add: [
          {
            guard: ({ context }) => !context.open && !isPlaced(context) && placeable(context),
            actions: [
              emit(({ context }) => ({ type: "values.placed", day: context.day, placed: true })),
              assign({ placed: true, landing: ({ context }) => context.landing + 1 }),
              enqueueActions(({ context, enqueue }) => {
                if (!(context.version?.values ?? []).some((v) => !isEmpty(v))) enqueue(openSheet);
              }),
            ],
          },
          { guard: ({ context }) => placeable(context), actions: assign({ landing: ({ context }) => context.landing + 1 }) },
        ],
        // Remove from this day folds the sheet and takes the panel off today's page; the
        // values are the account's and are not touched, so + Add sheet brings it back.
        _unplace: {
          guard: ({ context }) => context.open && isPlaced(context) && placeable(context),
          actions: [fold, unplace],
        },
        // Use puts the suggestion in the value line, keeping the example.
        _use: {
          guard: ({ context, event }) => {
            const draft = context.open && writable(context) && context.drafts.find((d) => d.id === event.id);
            return Boolean(draft && suggestionFor(context, draft));
          },
          actions: enqueueActions(({ context, event, enqueue }) => {
            const draft = context.drafts.find((d) => d.id === event.id);
            rename(enqueue, context, draft.id, suggestionFor(context, draft));
          }),
        },
        _add: {
          guard: ({ context }) => context.open && writable(context),
          // At the end, or at index `at` (Vim's o and O on a row).
          actions: assign(({ context, event }) => {
            const at = Number.isInteger(event.at) ? Math.max(0, Math.min(context.drafts.length, event.at)) : context.drafts.length;
            return { drafts: [...context.drafts.slice(0, at), blank(context.mint()), ...context.drafts.slice(at)] };
          }),
        },
        // A box lost focus: its row is left unless the keyboard went to the other box of
        // the same row (`to` names the row it went to, null for anywhere else).
        _blur: { guard: opened, actions: leaveRows(({ event }) => (event.id && event.to !== event.id ? [event.id] : [])) },
        // Done folds the sheet, saving what was typed.
        // An added panel left with no values holds nothing, so Done also takes it off the
        // day, as folding an empty choice point removes it.
        _done: {
          guard: opened,
          actions: [
            enqueueActions(({ context, enqueue }) => {
              const empty = placeable(context) && !savedValues(context.drafts).length && !(context.version?.values ?? []).length;
              enqueue(fold);
              if (empty) enqueue(unplace);
            }),
          ],
        },
        // A removal is immediate: Undo brings the value back (12, Undo). What was typed
        // elsewhere is saved first, so the removal is a step of its own.
        _remove: {
          guard: ({ context, event }) => context.open && writable(context) && held(context, event.id),
          actions: enqueueActions(({ context, event, enqueue }) => {
            const draft = context.drafts.find((d) => d.id === event.id);
            const drafts = context.drafts.filter((d) => d.id !== event.id);
            if (context.cut === event.id) enqueue.assign({ cut: null });
            enqueue.assign({ drafts, edited: context.edited.filter((id) => id !== event.id) });
            if (isEmpty(draft)) return;
            if (context.dirty) save(enqueue, context, savedValues(context.drafts));
            enqueue.assign({ dirty: false });
            save(enqueue, context, savedValues(drafts));
          }),
        },
        // A row moved to stand at index `to` (the up and down buttons, Alt+Up and Alt+Down)
        // is saved with the new order at once, naming no row as finished: Jev's answers
        // are kept by text, so a move asks nothing.
        _move: {
          guard: ({ context, event }) =>
            movable(context, event.id) && Number.isInteger(event.to) && context.drafts.findIndex((d) => d.id === event.id) !== event.to,
          actions: reorder(({ event }) => ({ id: event.id, to: event.to })),
        },
        // dd on a row: it stays where it is, greyed as Cut, until p, P, u or Escape.
        _cut: {
          guard: ({ context, event }) => movable(context, event.id),
          actions: assign({ cut: ({ event }) => event.id }),
        },
        // u on the cut row puts it back: it never left its place.
        _uncut: { guard: ({ context }) => context.cut !== null, actions: assign({ cut: null }) },
        // p or P on a row places the cut row below or above it.
        _paste: {
          guard: ({ context, event }) => context.cut !== null && held(context, event.at),
          actions: enqueueActions(({ context, event, enqueue }) => {
            const id = context.cut;
            const index = context.drafts.findIndex((d) => d.id === id);
            const rest = context.drafts.filter((d) => d.id !== id);
            const at = event.at === id ? index : rest.findIndex((d) => d.id === event.at) + (event.below ? 1 : 0);
            enqueue.assign({ cut: null });
            if (at !== index) reorderNow(enqueue, context, id, at);
          }),
        },
        _see: {
          guard: opened,
          actions: [
            stopChild("lookup"),
            spawnChild("lookup", {
              id: "lookup",
              input: ({ context }) => ({ ask: context.ask, day: context.day }),
            }),
          ],
        },
        _back: { actions: [stopChild("lookup"), assign({ viewing: null })] },
      },
      states: {
        idle: {
          on: { _edit: { guard: typable, target: "typing", actions: edit } },
        },
        // Typing within the window joins the one save at its end: a throttle, not a
        // debounce, so the targetless edits below never restart the timer.
        typing: {
          on: { _edit: { guard: typable, actions: edit } },
          after: { throttle: { target: "idle", actions: saveWaiting } },
        },
      },
    },
    failed: { on: { add: { actions: handBack } } },
  },
});
