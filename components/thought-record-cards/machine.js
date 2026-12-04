import { setup, assign, enqueueActions, fromPromise } from "xstate";

// The view component that shows the thought records of the journal day on the page (6.4).
// It owns only UI state — the day shown, that day's thought records as the fact last
// announced them, which ones are open, their drafts, and which wait to be saved — and
// points at one fact for them: it asks thought-records: list for the shown day and follows
// thought-record.changed / thought-record.deleted after (4.3, fourth rule). The day comes
// from day.shown, so the rule for which day the journal shows stays in journal-entry.
// Writing leaves as thought-record.saved, at a throttle while typing and at once on blur or
// Done (4.3, third rule), naming the boxes the user finished so `thought-records` knows when
// the thought is written; a save with every part empty is how the fact learns to remove one.
// The feeling comes from the two emotion pickers the view draws (8), through emotion.picked;
// the traps are the options of the built-in Thinking traps evaluator, from evaluators: list.
// The ask, the id minting, the clock and the throttle arrive through input, so the machine
// is importable in Node.

export const FIELDS = ["situation", "thought", "balanced"];
const PICKS = ["emotion", "before", "trap", "after"];

// The built-in Thinking traps evaluator and its one pick question, found by these fixed
// ids. They are repeated here, not imported, because components never import each other
// (11.2); `evaluators` keeps them fixed.
export const TRAPS = "01M6F0VJ1HT7PJE6NV8MBA7NJF";
export const TRAP_QUESTION = "01M6F0VJ1JRXDB4YJK2Z78V2AW";

const pad = (n) => String(n).padStart(2, "0");

// The device's local date, as a journal day dates itself; the shown day until the
// journal page first says which day it shows.
export const dateOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const EMPTY = { situation: "", thought: "", balanced: "", emotion: null, before: null, trap: null, after: null };
const blank = (id, day) => ({ id, day, ...EMPTY });
const draftOf = (r) => ({
  id: r.id,
  day: r.day,
  situation: r.situation,
  thought: r.thought,
  balanced: r.balanced,
  emotion: r.emotion,
  before: r.before,
  trap: r.trap,
  after: r.after,
});

export const isEmpty = (d) => FIELDS.every((k) => !d[k].trim()) && PICKS.every((k) => d[k] === null);

const held = (context, id) => context.thoughtRecords.find((r) => r.id === id);

// Thought records are written exactly while the day's own text is: the journal page says
// so in day.shown, which keeps yesterday open until 2:00 (13, Journal). Before it has said,
// or from a sender that does not say, only today's date is written on. An earlier day's
// thought records open to be read.
export const writable = (context) => context.dayWritable ?? context.day === dateOf(context.now());

// An empty draft is never saved while the sheet is open: to `thought-records` that save
// removes a kept one, and the user may be clearing a box only to write it again.
export const savable = (draft) => Boolean(draft) && !isEmpty(draft);

export const draftIn = (context, id) => context.drafts.find((d) => d.id === id);

const saveOne = (enqueue, draft, finished = []) => {
  if (!savable(draft)) return false;
  enqueue.emit({ type: "thought-record.saved", ...draft, ...(finished.length ? { finished } : {}) });
  return true;
};

// Every open sheet with typing that waits to be saved is saved, at the throttle's end. An
// emptied one stays waiting, so a change from the fact does not refill what was cleared.
const saveWaiting = enqueueActions(({ context, enqueue }) => {
  enqueue.assign({ dirty: context.dirty.filter((id) => !saveOne(enqueue, draftIn(context, id))) });
});

const without = (list, id) => list.filter((x) => (x.id ?? x) !== id);

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// The day's thought records after one change from the fact. Another day's change passes
// by; an older version than the one held is stale (4.3), and an equal one may carry a new
// pending flag or a suggestion, so it is taken.
const changedList = (context, event) => {
  if (event.type === "thought-record.deleted") return context.thoughtRecords.filter((r) => r.id !== event.id);
  const r = event.thoughtRecord;
  if (r.day !== context.day) return context.thoughtRecords;
  const was = held(context, r.id);
  if (was && r.version < was.version) return context.thoughtRecords;
  return [...context.thoughtRecords.filter((x) => x.id !== r.id), r].sort(byId);
};

// Each open sheet follows a change only while nothing typed in it waits to be saved, so a
// change never overwrites what is on screen. One that is gone closes.
const follow = enqueueActions(({ context, event, enqueue }) => {
  const thoughtRecords = changedList(context, event);
  let { drafts, dirty } = context;
  for (const draft of context.drafts) {
    const record = thoughtRecords.find((r) => r.id === draft.id);
    if (!record && held(context, draft.id)) {
      drafts = without(drafts, draft.id);
      dirty = without(dirty, draft.id);
    } else if (record && !dirty.includes(draft.id)) drafts = drafts.map((d) => (d.id === draft.id ? draftOf(record) : d));
  }
  enqueue.assign({ thoughtRecords, drafts, dirty });
});

const opened = (context, event) => Boolean(draftIn(context, event.id));

// The sheets left unfolded on the day before a reload open again, in the order they were
// opened; one no longer kept, or not of this day, is skipped.
const reopened = (context, thoughtRecords) =>
  context.unfolded
    .read(context.day)
    .map((id) => thoughtRecords.find((r) => r.id === id && r.day === context.day))
    .filter(Boolean)
    .map(draftOf);

const edit = assign(({ context, event }) => ({
  drafts: context.drafts.map((d) => (d.id === event.id ? { ...d, [event.field]: event.value } : d)),
  dirty: context.dirty.includes(event.id) ? context.dirty : [...context.dirty, event.id],
}));

const typable = ({ context, event }) =>
  writable(context) && opened(context, event) && FIELDS.includes(event.field) && typeof event.value === "string";

// A pick (a feeling, a rating, a trap) is saved at once as a step of its own (12, Undo).
// Typing that waits goes first, in its own save, so Undo takes back the pick alone.
function pick(context, enqueue, id, parts) {
  const draft = draftIn(context, id);
  if (Object.keys(parts).every((k) => JSON.stringify(draft[k]) === JSON.stringify(parts[k]))) return;
  if (context.dirty.includes(id)) saveOne(enqueue, draft);
  const next = { ...draft, ...parts };
  enqueue.assign({ drafts: context.drafts.map((d) => (d.id === id ? next : d)), dirty: without(context.dirty, id) });
  // A feeling cleared from a sheet with nothing else in it removes the record, as a fold
  // with everything empty does.
  if (savable(next) || held(context, id)) enqueue.emit({ type: "thought-record.saved", ...next });
}

// The picker ids the view gives each open sheet's two emotion pickers (8): the feeling
// and how strong it was, and the same feeling rated again.
export const pickerId = (id, which) => `tr-${id}-${which}`;
const PICKER = /^tr-([0-9A-HJKMNP-TV-Z]{26})-(before|after)$/;

const emotionPicked = enqueueActions(({ context, event, enqueue }) => {
  const [, id, which] = PICKER.exec(event.for) ?? [];
  if (!id || !writable(context) || !draftIn(context, id)) return;
  const intensity = Number.isInteger(event.intensity) ? event.intensity : null;
  if (which === "after") return pick(context, enqueue, id, { after: intensity });
  const word = typeof event.emotion === "string" ? event.emotion.trim() : "";
  const emotion = word
    ? { word, energy: event.energy ?? null, pleasantness: event.pleasantness ?? null, mapped: event.mapped === true }
    : null;
  pick(context, enqueue, id, { emotion, before: intensity });
});

// Delete takes the sheet away whatever it holds, by saving it empty, which `thought-records`
// makes a step Undo takes back (12, Undo). What was typed and waits goes first, so the Undo
// brings back all of it; with the draft gone nothing typed is saved after. A new one with
// nothing in it was never kept, so nothing is sent.
const discard = enqueueActions(({ context, event, enqueue }) => {
  const draft = draftIn(context, event.id);
  if (context.dirty.includes(draft.id)) saveOne(enqueue, draft);
  if (held(context, draft.id) || !isEmpty(draft)) enqueue.emit({ type: "thought-record.saved", ...draft, ...EMPTY });
  enqueue.assign({ drafts: without(context.drafts, event.id), dirty: without(context.dirty, event.id) });
});

// Done folds the one sheet: it is saved with every box finished. Folded with everything
// empty, a kept one is deleted, by saving it empty, which `thought-records` makes a step
// Undo takes back (12, Undo); a new one was never kept, so nothing is sent.
const fold = enqueueActions(({ context, event, enqueue }) => {
  const draft = draftIn(context, event.id);
  if (writable(context) && isEmpty(draft) && held(context, draft.id)) enqueue.emit({ type: "thought-record.saved", ...draft });
  else if (writable(context)) saveOne(enqueue, draft, FIELDS);
  enqueue.assign({ drafts: without(context.drafts, event.id), dirty: without(context.dirty, event.id) });
});

// A box losing the keyboard saves its sheet at once with that box finished, also when the
// throttle saved its text already: a finished thought is what starts the trap suggestion,
// and a finished box ends the stretch of typing (12, Undo).
const settle = enqueueActions(({ context, event, enqueue }) => {
  if (!writable(context) || !FIELDS.includes(event.field)) return;
  const draft = draftIn(context, event.id);
  if (saveOne(enqueue, draft, [event.field])) enqueue.assign({ dirty: without(context.dirty, event.id) });
});

// --- The thinking trap ---------------------------------------------------------------

// The Thinking traps evaluator's options, as the evaluator lists them now; null when the
// evaluator is not listed (its feature hidden) or its question has no options, and then a
// sheet shows no trap at all.
export function trapOptions(context) {
  const evaluator = context.evaluators.find((e) => e.id === TRAPS);
  const question = evaluator?.questions?.find((q) => q.id === TRAP_QUESTION && q.kind === "pick");
  const options = (question?.options ?? []).filter((o) => !o.removing && typeof o.name === "string" && o.name.trim());
  return options.length ? options : null;
}

// What the trap part of an open sheet shows: the chips, the one suggested (shown only while
// no trap is chosen, as the fact keeps it after), why it is suggested, and the hint while
// there is no thought to suggest one for.
export function trapField(context, draft) {
  const options = trapOptions(context);
  if (!options) return null;
  const suggestion = draft.trap === null ? held(context, draft.id)?.suggestion ?? null : null;
  const suggested = suggestion && options.find((o) => o.id === suggestion.option);
  return {
    chips: options.map((o) => ({
      id: o.id,
      name: o.name,
      chosen: o.id === draft.trap,
      tag: suggested?.id === o.id ? (suggestion.sure ? "Suggested" : "Not sure") : null,
    })),
    why: suggested ? { name: suggested.name, description: typeof suggested.description === "string" ? suggested.description : "" } : null,
    hint: draft.trap === null && !suggested && !draft.thought.trim() ? "The app suggests one once the thought is written." : null,
  };
}

// A folded card: the situation over the thought, the balanced thought, and one line with
// the feeling, how strong it was and is now, and the trap chosen, or the one suggested with
// its tag while none is.
export function cardOf(context, record) {
  const options = trapOptions(context) ?? [];
  const chosen = options.find((o) => o.id === record.trap);
  const suggested = record.trap === null && record.suggestion ? options.find((o) => o.id === record.suggestion.option) : null;
  const trap = chosen ? { name: chosen.name, tag: null } : suggested ? { name: suggested.name, tag: record.suggestion.sure ? "Suggested" : "Not sure" } : null;
  const word = record.emotion?.word ?? null;
  const shift =
    word || trap
      ? {
          word,
          before: word ? record.before : null,
          after: word ? record.after : null,
          down: word != null && record.before != null && record.after != null && record.after < record.before,
          trap,
        }
      : null;
  return { situation: record.situation.trim(), thought: record.thought.trim(), balanced: record.balanced.trim(), shift };
}

// The keys of the list of cards (12, "Vim keys"): the arrows always, and with Vim keys on
// j, k, gg, G, and o to add a thought record. `afterG` is whether a g was pressed just
// before, which makes this g the second of gg; "g" alone waits for its second press.
// Enter needs nothing here: a card is a button.
const plain = (e) => !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing;
export function rowAction(e, vimKeys, afterG = false) {
  if (!plain(e)) return null;
  const arrow = { ArrowDown: "down", ArrowUp: "up" }[e.key];
  if (arrow || !vimKeys) return arrow ?? null;
  if (e.key === "g") return afterG ? "first" : "g";
  return { j: "down", k: "up", G: "last", o: "add" }[e.key] ?? null;
}

// The row a move lands on, or "leave" past either end, where the key is left to what is
// around the list (journal-entry moves on from there).
export function rowTarget(action, at, count) {
  const to = { down: at + 1, up: at - 1, first: 0, last: count - 1 }[action];
  if (to === undefined) return null;
  return to < 0 || to >= count ? "leave" : to;
}

// The keys of the trap chips: ← and →, and h and l with Vim keys on, move by one chip;
// none wraps, so the ends are felt.
export function chipMove(e, vimKeys) {
  if (!plain(e)) return null;
  const arrow = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (arrow || !vimKeys) return arrow ?? null;
  return { h: -1, l: 1 }[e.key] ?? null;
}

// j in Vim's normal mode on a box's last line, or k on its first, moves to the next or
// the previous box (12, "Vim keys"). A count, an operator or a half-typed command keeps
// the key Vim's.
export function boxEdge(e, vim, line, { first, last }) {
  if (!vim || vim.insertMode || vim.visualMode || !plain(e)) return null;
  const s = vim.inputState;
  if (s && (s.operator || s.keyBuffer?.length || s.prefixRepeat?.length || s.motionRepeat?.length)) return null;
  if (e.key === "j" && line >= last) return "down";
  if (e.key === "k" && line <= first) return "up";
  return null;
}

const isDay = (v) => typeof v === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v);

// The keyboard goes back to the row under the sheets (4.3, one view instructing another).
const handBack = ({ context }) => context.send?.("sheet-picker", "focus", {});

// An add that arrived during the load acts now that the day is in. + Add sheet is pressed
// and its list closed by then, so a lost add would leave the keyboard with nothing.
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

export const machine = setup({
  actors: {
    load: fromPromise(({ input }) => input.ask("thought-records", "list", { day: input.day })),
    // On a page without a settings fact the ask replies no-answerer and the boxes stay plain.
    settings: fromPromise(({ input }) => input.ask("settings", "read", {})),
    // The Thinking traps evaluator's options; on a page without the evaluators fact the
    // reply is no-answerer and a sheet shows no trap.
    evaluators: fromPromise(({ input }) => input.ask("evaluators", "list", {})),
  },
  delays: {
    throttle: ({ context }) => context.throttleMs,
  },
}).createMachine({
  id: "thought-record-cards",
  meta: {
    description:
      "Shows the thought records of the journal day on the page, under the day's text, in a " +
      "section named \"Thought records\" for screen readers, with no heading shown; a day with " +
      "none shows nothing, takes no room and takes no keyboard. The add command, from Thought " +
      "record under + Add sheet, adds one on a day that can be written and opens it in place " +
      "with the keyboard in Situation. An open sheet holds the parts in the book's order: " +
      "Situation and Automatic thought side by side, or one under the other on a narrow width; " +
      "Feeling, an emotion picker for the feeling's word and how strong it is; Thinking trap; " +
      "Balanced thought; and, once a feeling is picked, \"<feeling> now\", the same picker with " +
      "the word fixed, showing only its slider with the earlier rating marked; then Delete and " +
      "Done. Thinking trap shows the options of the Thinking traps evaluator as chips; until " +
      "there is a thought it says \"The app suggests one once the thought is written.\" Once the thought " +
      "is written and left, the app suggests a trap: its chip is tagged Suggested, or Not sure " +
      "with a dashed tag when the app is not sure, and a line under the chips says what that " +
      "trap is. Pressing a chip chooses it, and the tag and the line go. While the Thinking " +
      "traps evaluator is not listed, as while its feature is hidden, a sheet shows no trap. " +
      "The three text boxes grow with what is written and take Vim's keys when Vim keys is on, " +
      "where p pastes text or a link copied in the reader. What is written is saved a short " +
      "time into typing and at once when a box loses focus; a feeling picked or rated and a " +
      "trap chosen are saved at once, each one step Undo takes back. Done, or Escape, folds " +
      "the sheet into a card: Thought record, the situation in grey over the thought, the " +
      "balanced thought under Balanced when it is written, and one line with the feeling, how " +
      "strong it was and is now, and the trap, such as \"Anxious 80% → 35% · Jumping to conclusions\", the " +
      "second number green when it went down, and a suggested trap with its tag while none is " +
      "chosen. With Vim keys on, the first Escape in a box leaves insert mode and the next one " +
      "folds the sheet; Escape in the feeling's word field folds it too, but Escape in the grid " +
      "of feelings only closes the grid. Pressing anywhere on a card opens it again. Each " +
      "thought record folds and opens on its own, so several can be open at once; the ones left " +
      "open stay open after a reload, kept per day in this browser. A thought record folded " +
      "with nothing in it is deleted at once, with the short notice whose Undo brings it back. " +
      "Delete, to the left of Done, does the same whatever it holds, and Undo brings back " +
      "everything; the sheet goes and the keyboard moves to the next row, or, with none, onto " +
      "the + Add sheet row; after a press nothing moves. A new one with nothing in it just goes, " +
      "with no notice. An open sheet follows Undo and Redo while nothing typed in it waits to be " +
      "saved. Thought records are written exactly while the day's own text is, as the journal " +
      "page says: today's page, also past midnight until the journal's day ends at 2:00; then " +
      "an open sheet becomes read only. On an earlier day a card opens to be read: the boxes " +
      "cannot be typed in, the feeling, its ratings and the trap are said in words, and Close " +
      "stands instead of Delete and Done. It follows the day the journal page shows from " +
      "day.shown, and shows today until the page has said. The arrow keys, and with Vim keys on " +
      "j, k, gg and G, step through the cards and the open sheets; Enter opens a card, and o " +
      "adds a thought record. An open sheet takes the keyboard in Situation, or, on an earlier " +
      "day, on Close. Tab walks the parts in order. In a box, in Vim's normal mode, j on the " +
      "last line goes to the next box and k on the first line to the box before, and from the " +
      "last or first box on to the row after or before the sheet. On the trap chips ← and →, " +
      "and h and l with Vim keys on, move from chip to chip, and Space or Enter chooses one. " +
      "Escape folds the sheet and the keyboard stays on its card. A move past the first row or " +
      "the last is left to the page around the list, so the journal page moves the keyboard on " +
      "from there.",
    kind: "view",
    emits: ["thought-record.saved"],
    asks: ["thought-records: list", "settings: read", "evaluators: list"],
    sends: ["sheet-picker: focus"],
    attributes: [],
  },
  context: ({ input }) => ({
    ask: input.ask,
    send: input.send,
    // Puts text copied in the reader in Vim's unnamed register, so p pastes it.
    pushRegister: input.pushRegister,
    mint: input.mint,
    now: input.now,
    throttleMs: input.throttleMs ?? 400,
    // Which thought records were unfolded, per day, kept by the view across reloads (3.1);
    // without it every sheet starts folded.
    unfolded: input.unfolded ?? { read: () => [] },
    day: dateOf(input.now()),
    // Whether the journal page says the shown day can be written; null until it has.
    dayWritable: null,
    thoughtRecords: [],
    // The open thought records as typed and picked, in the order they were opened, and the
    // ids of those whose typing waits to be saved.
    drafts: [],
    dirty: [],
    vimKeys: false,
    // Counts each add, so the view knows to give the new sheet the keyboard: a command has
    // no reply, and the view is not who sent it.
    landing: 0,
    // Whether an add arrived while the day was still loading; it acts once the day is in.
    addWaiting: false,
    evaluators: [],
  }),
  // Beside the states, so the answers arrive whatever the sheet is doing; an event that
  // races one is held until its reply lands (4.2).
  invoke: [
    {
      src: "settings",
      input: ({ context }) => ({ ask: context.ask }),
      onDone: { actions: assign({ vimKeys: ({ event }) => event.output?.vimKeys === true }) },
      onError: { actions: [] },
    },
    {
      src: "evaluators",
      input: ({ context }) => ({ ask: context.ask }),
      onDone: {
        guard: ({ event }) => Array.isArray(event.output?.evaluators),
        actions: assign({ evaluators: ({ event }) => event.output.evaluators }),
      },
      onError: { actions: [] },
    },
  ],
  initial: "loading",
  on: {
    // Text or a link copied in the reader: Vim's p reads Vim's own register, not the
    // system clipboard, so it goes there too.
    "text.copied": { actions: ({ context, event }) => context.pushRegister?.(event.text) },
    "link.copied": { actions: ({ context, event }) => context.pushRegister?.(event.text) },
    "settings.changed": { actions: assign({ vimKeys: ({ event }) => event.vimKeys === true }) },
    // What held the keyboard went: the row after the sheets is its natural place (4.3, one
    // view instructing another).
    _handBack: { actions: handBack },
    "evaluator.changed": {
      actions: assign({ evaluators: ({ context, event }) => [...context.evaluators.filter((e) => e.id !== event.evaluator.id), event.evaluator] }),
    },
    "evaluator.deleted": { actions: assign({ evaluators: ({ context, event }) => context.evaluators.filter((e) => e.id !== event.id) }) },
    // Moving to another day settles the open thought records and asks for the new day's.
    // The same day closing to writing (the journal's day ends at 2:00) saves what was typed
    // while it was open, and the open sheets stay, now to be read.
    "day.shown": [
      {
        guard: ({ context, event }) => isDay(event.day) && event.day !== context.day,
        target: ".loading",
        actions: [
          saveWaiting,
          assign(({ event }) => ({
            day: event.day,
            dayWritable: typeof event.writable === "boolean" ? event.writable : null,
            drafts: [],
            dirty: [],
            thoughtRecords: [],
            addWaiting: false,
          })),
        ],
      },
      {
        guard: ({ event }) => isDay(event.day),
        actions: [saveWaiting, assign({ dayWritable: ({ event }) => (typeof event.writable === "boolean" ? event.writable : null) })],
      },
    ],
  },
  states: {
    // A change the fact makes meanwhile is held for this ask and arrives once the reply has
    // landed (4.2).
    loading: {
      invoke: {
        src: "load",
        input: ({ context }) => ({ ask: context.ask, day: context.day }),
        onDone: [
          {
            guard: ({ event }) => Array.isArray(event.output?.thoughtRecords),
            target: "ready",
            actions: [
              assign(({ context, event }) => {
                const thoughtRecords = [...event.output.thoughtRecords].sort(byId);
                return { thoughtRecords, drafts: reopened(context, thoughtRecords) };
              }),
              addNow,
            ],
          },
          // The fact could not answer: an honest failure rather than an empty day.
          { target: "failed", actions: addRefused },
        ],
        onError: { target: "failed", actions: addRefused },
      },
      on: { add: { actions: assign({ addWaiting: true }) } },
    },
    ready: {
      initial: "idle",
      on: {
        // A new one opens beside any already open; it is saved once something is in it.
        _add: { guard: ({ context }) => writable(context), actions: assign(({ context }) => ({ drafts: [...context.drafts, blank(context.mint(), context.day)] })) },
        add: {
          guard: ({ context }) => writable(context),
          actions: assign(({ context }) => ({ drafts: [...context.drafts, blank(context.mint(), context.day)], landing: context.landing + 1 })),
        },
        _open: {
          guard: ({ context, event }) => Boolean(held(context, event.id)) && !opened(context, event),
          actions: assign(({ context, event }) => ({ drafts: [...context.drafts, draftOf(held(context, event.id))] })),
        },
        _blur: { guard: ({ context, event }) => opened(context, event), actions: settle },
        _trap: {
          guard: ({ context, event }) =>
            writable(context) && opened(context, event) && Boolean(trapOptions(context)?.some((o) => o.id === event.option)),
          actions: enqueueActions(({ context, event, enqueue }) => pick(context, enqueue, event.id, { trap: event.option })),
        },
        "emotion.picked": { actions: emotionPicked },
        _done: { guard: ({ context, event }) => opened(context, event), actions: fold },
        _delete: { guard: ({ context, event }) => writable(context) && opened(context, event), actions: discard },
        "thought-record.changed": { actions: follow },
        "thought-record.deleted": { actions: follow },
      },
      states: {
        idle: {
          on: { _edit: { guard: typable, target: "typing", actions: edit } },
        },
        // Typing within the window, in any open sheet, joins the one save at its end: a
        // throttle, not a debounce, so the targetless edits below never restart the timer.
        typing: {
          on: { _edit: { guard: typable, actions: edit } },
          after: { throttle: { target: "idle", actions: saveWaiting } },
        },
      },
    },
    failed: { on: { add: { actions: handBack } } },
  },
});
