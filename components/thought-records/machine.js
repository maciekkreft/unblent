import { setup, assign, fromPromise, enqueueActions, and } from "xstate";
import { ulid } from "ulid";

// The fact component that owns the thought records (3.1), replicated (5) the way
// `choice-points` is: local-first, cached in the browser, numbering versions itself while
// signed out and syncing to the per-user server when signed in. The last write wins and a
// delete is a tombstone that always wins (5). The view where the user acted emits
// thought-record.saved (4.3, fifth rule). The thinking trap is suggested the way `matrices`
// suggests a place. Everything with a side effect (the store, the network, the asks)
// arrives through input, so this stays a pure definition importable in Node.

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const isId = (v) => typeof v === "string" && ULID.test(v);
const isDay = (v) => typeof v === "string" && DAY.test(v);
const str = (v) => (typeof v === "string" ? v : "");
const filled = (s) => typeof s === "string" && s.trim() !== "";

const TEXTS = ["situation", "thought", "balanced"];
// The user's own fields, in the record's key order. A step carries and compares only
// these, because the suggestion is the fact's, not the user's.
const OWN = ["situation", "thought", "emotion", "before", "trap", "balanced", "after"];

// The id is a ULID the view minted when the user added the thought record, so its first
// ten characters are that moment; reading it from there needs no clock here and no column
// on the server.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const createdAt = (id) => new Date([...id.slice(0, 10)].reduce((ms, c) => ms * 32 + CROCKFORD.indexOf(c), 0)).toISOString();

// --- Records --------------------------------------------------------------------------

// A copy from storage, the network or a step may hold anything: what cannot be read counts
// as not picked, not rated or not chosen.
const axis = (v) => (typeof v === "number" && Number.isFinite(v) && v >= -1 && v <= 1 ? v : null);
const emotionOf = (v) =>
  v && typeof v === "object" && filled(v.word) && typeof v.mapped === "boolean"
    ? { word: v.word, energy: axis(v.energy), pleasantness: axis(v.pleasantness), mapped: v.mapped }
    : null;
const ratingOf = (v) => (Number.isInteger(v) && v >= 0 && v <= 100 && v % 5 === 0 ? v : null);
const trapOf = (v) => (isId(v) ? v : null);
const suggestionOf = (v) => (v && typeof v === "object" && isId(v.option) && typeof v.sure === "boolean" ? { option: v.option, sure: v.sure } : null);

const ownOf = (r) => ({
  situation: str(r.situation),
  thought: str(r.thought),
  emotion: emotionOf(r.emotion),
  before: ratingOf(r.before),
  trap: trapOf(r.trap),
  balanced: str(r.balanced),
  after: ratingOf(r.after),
});

// One fixed shape and key order, so two copies of the same content compare equal as text.
const toRecord = (r) => ({
  id: r.id,
  day: r.day,
  ...ownOf(r),
  suggestion: suggestionOf(r.suggestion),
  version: Number.isInteger(r.version) && r.version >= 1 ? r.version : 1,
  ...(r.deleted === true ? { deleted: true } : {}),
  // The step that last wrote it in this browser (12, Undo); the server never has it.
  ...(typeof r.step === "string" ? { step: r.step } : {}),
});

// What a write carries, and what decides whether a change is a new version.
const content = (r) => ({ day: r.day, ...Object.fromEntries(OWN.map((k) => [k, r[k]])), suggestion: r.suggestion });
const same = (a, b) => JSON.stringify(content(a)) === JSON.stringify(content(b));
const own = (r) => Object.fromEntries(OWN.map((k) => [k, r[k]]));
const sameOwn = (a, b) => JSON.stringify(own(a)) === JSON.stringify(own(b)) && Boolean(a.deleted) === Boolean(b.deleted);
// A feeling picked or rated, or a trap chosen: the parts that are not typed.
const PICKS = ["emotion", "before", "trap", "after"];
const samePicks = (a, b) => PICKS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

// A tombstone is kept for the sync (5) but never listed or announced as a change.
const visible = (r) => r && !r.deleted;

const announce = (context, r) => {
  const { deleted, version, step, ...rest } = r;
  return { ...rest, createdAt: createdAt(r.id), version, pending: context.outbox.has(r.id) };
};

function replyList(context, day, reply) {
  const thoughtRecords = [...context.thoughtRecords.values()]
    .filter((r) => visible(r) && (day === undefined || r.day === day))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((r) => announce(context, r));
  reply({ thoughtRecords });
}

// The suggestion held before, kept while the thought stays the same: the view never sends
// one (thought-record.saved), and Undo never takes one away.
const keepSuggestion = (next, before) => ({ ...next, suggestion: before && before.thought === next.thought ? before.suggestion : null });

// --- Changes --------------------------------------------------------------------------

// The one place a changed record is kept, stored and announced. A change of content is
// a new version: signed out it is minted here; signed in the record keeps the version
// it holds, is queued in the outbox (coalesced by id, keeping the first unsynced base)
// and a drain is asked for.
function commit(context, enqueue, next) {
  const current = context.thoughtRecords.get(next.id);
  const changed = !current || !same(current, next) || Boolean(next.deleted) !== Boolean(current.deleted);
  let r = next;
  if (changed && context.userId == null) r = { ...next, version: current ? current.version + 1 : 1 };
  else if (current) r = { ...next, version: current.version };
  context.thoughtRecords.set(r.id, r);
  enqueue(() => context.store.put(r).catch(() => {}));
  if (changed && context.userId != null) {
    const existing = context.outbox.get(r.id);
    const row = outboxRow(r, existing ? existing.baseVersion : current ? current.version : null);
    context.outbox.set(r.id, row);
    enqueue(() => context.store.outboxPut(row).catch(() => {}));
  }
  if (r.deleted) {
    if (visible(current)) enqueue.emit({ type: "thought-record.deleted", id: r.id, day: r.day });
  } else {
    enqueue.emit({ type: "thought-record.changed", thoughtRecord: announce(context, r) });
  }
  if (changed && context.userId != null) enqueue.raise({ type: "_drain" });
}

const outboxRow = (r, baseVersion) => ({ id: r.id, ...content(r), baseVersion, ...(r.deleted ? { deleted: true } : {}) });

// --- Steps (12, Undo) -------------------------------------------------------------------

// A thought record as a step names it: the user's own fields, whether it is deleted, and
// `prior`, the step that wrote it before this one, so an Undo leaves it as that step left
// it and the step before can be undone next.
const entry = (r, prior = r.step) => ({
  kind: "thought-record",
  id: r.id,
  ...own(r),
  deleted: Boolean(r.deleted),
  ...(prior ? { prior } : {}),
});
const todayFrom = (picture) => (isDay(picture?.today) ? picture.today : null);

// What a thought record undone back past every step this browser knows of is stamped with.
const before = (e, step) => e.prior ?? `^${step}`;

// What a step is about, as people read it after "Undo:": the situation's first line, or
// the thought's when there is no situation.
const NAME_MAX = 40;
function nameOf(r) {
  const lineOf = (text) => str(text).split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const line = lineOf(r.situation) || lineOf(r.thought);
  if (!line) return "a thought record";
  return `thought record ${line.length > NAME_MAX ? `${line.slice(0, NAME_MAX).trimEnd()}…` : line}`;
}

// Every save that changes the user's own fields is a step. One stretch of typing in one
// thought record is one step, from its first save until a save names boxes the user
// finished; a save while that stretch last wrote it joins it. A feeling picked or rated
// and a trap chosen are a step each, and end the stretch. Adding one is the first save's
// step, whose Undo deletes it again; a delete is a step of its own, which asks for the
// notice.
function recordStep(context, enqueue, was, next, event) {
  const open = context.stretch;
  const finished = Array.isArray(event.finished) && event.finished.length > 0;
  const removing = Boolean(next.deleted);
  const picking = !removing && !samePicks(was ?? ownOf({}), next);
  const joins = !removing && !picking && open != null && open.id === next.id && was?.step === open.step;
  const step = joins ? open.step : context.mint();
  const first = joins ? open.before : was ? entry(was) : entry({ ...next, deleted: true }, null);
  commit(context, enqueue, { ...next, step });
  enqueue.emit({
    type: "step.recorded",
    id: step,
    owner: "thought-records",
    label: `${removing ? "delete" : first.deleted ? "add" : "edit"} ${nameOf(removing ? was : next)}`,
    undo: first,
    redo: entry({ ...next, step }, first.prior ?? null),
    ...(removing ? { notice: true } : {}),
  });
  const stretch = removing || picking || finished ? null : { step, id: next.id, before: first };
  context.stretch = stretch;
  enqueue.assign({ stretch });
}

// A step's payload holds the user's own fields as this fact wrote them.
const isOwn = (p) =>
  TEXTS.every((k) => typeof p[k] === "string") &&
  (p.emotion === null || emotionOf(p.emotion) !== null) &&
  ["before", "after"].every((k) => p[k] === null || ratingOf(p[k]) !== null) &&
  (p.trap === null || isId(p.trap));

// An Undo or Redo of one of this fact's steps. It is applied only while the thought record
// is as the step left it, last written in this browser by that step; anything the user's
// own fields took since, here, in another tab or on another device, refuses it. A
// suggestion written since is not such a change (see adopt), and it stays while the thought
// is the same. A deleted thought record comes back with a restore write (5). A thought
// record of a day that has closed is refused.
function applyStep(context, event, enqueue) {
  if (event.owner !== "thought-records") return;
  const settle = (outcome, reason) =>
    enqueue.emit({ type: "step.settled", id: event.id, owner: "thought-records", outcome, ...(reason ? { reason } : {}) });
  context.stretch = null;
  enqueue.assign({ stretch: null });
  const p = event.payload ?? {};
  const undoing = event.type === "step.undone";
  const current = isId(p.id) ? context.thoughtRecords.get(p.id) : null;
  if (p.kind !== "thought-record" || !current || !isOwn(p)) return settle("refused", "changed");
  if (current.step !== (undoing ? event.id : before(p, event.id))) return settle("refused", "changed");
  // Thought records are written only while their journal day is (13, Journal).
  if (context.today != null && current.day !== context.today) return settle("refused", "closed");
  const { deleted: _, ...live } = current;
  const next = keepSuggestion({ ...live, ...ownOf(p) }, current);
  commit(context, enqueue, { ...next, ...(p.deleted ? { deleted: true } : {}), step: undoing ? before(p, event.id) : event.id });
  settle("applied");
  suggest(context, enqueue);
}

// Nothing written, picked, rated or chosen. A text of only spaces and blank lines counts
// as empty, so a sheet left with a stray blank line is not kept.
const blank = (r) => TEXTS.every((k) => r[k].trim() === "") && PICKS.every((k) => r[k] === null);

// A new id adds a thought record to its day, unless it is blank: the view may save a sheet
// the user opened and left empty, and that is not a thought record yet. A save to one
// already kept changes its parts and keeps its day, except that a blank save removes it:
// that is how the view says it is gone, for its Delete button and for a sheet folded with
// everything emptied. Its tombstone keeps what it had, so it could still be restored. A
// deleted id stays deleted (5).
function applySave(context, event, enqueue) {
  if (!isId(event.id)) return;
  const was = context.thoughtRecords.get(event.id);
  if (was?.deleted) return;
  const parts = ownOf(event);
  // The thought is being typed until a save names it finished; it is not asked about
  // meanwhile.
  const finished = Array.isArray(event.finished) ? event.finished : [];
  if (finished.includes("thought")) context.typing.delete(event.id);
  else if (parts.thought !== (was?.thought ?? "")) context.typing.add(event.id);
  if (!was) {
    if (!isDay(event.day) || blank(parts)) return;
    recordStep(context, enqueue, null, toRecord({ id: event.id, day: event.day, ...parts }), event);
    return suggest(context, enqueue);
  }
  if (blank(parts)) return recordStep(context, enqueue, was, { ...was, deleted: true }, event);
  const next = keepSuggestion({ ...was, ...parts }, was);
  if (same(was, next)) {
    // Boxes finished with nothing new to save still end the stretch of typing.
    if (finished.length && context.stretch?.id === event.id) {
      context.stretch = null;
      enqueue.assign({ stretch: null });
    }
    return suggest(context, enqueue);
  }
  recordStep(context, enqueue, was, next, event);
  suggest(context, enqueue);
}

// --- Suggestions --------------------------------------------------------------------------

// The built-in Thinking traps evaluator and its one pick question, found by these fixed
// ids, the same in every account. They are repeated here, not imported, because components
// never import each other (11.2); `evaluators` keeps them fixed so this fact can find them.
const TRAPS = "01M6F0VJ1HT7PJE6NV8MBA7NJF";
const TRAP_QUESTION = "01M6F0VJ1JRXDB4YJK2Z78V2AW";

// Sure from 75%: the same split evaluator-list uses to tell Yes from Probably yes.
const SURE_FROM = 0.75;

// The evaluator as listed or announced; one being removed counts as not listed.
const trapsOf = (r) => (r && r.id === TRAPS && r.removing !== true ? r : null);

const live = (items) => (Array.isArray(items) ? items : []).filter((x) => x && !x.removing);

// The question as llm: decide is asked it, or null when it cannot be asked: missing,
// switched off, empty, no longer a pick question, or without two options of distinct
// names, because Jev knows an option by its name. The evaluator's own switch is not read:
// it is the try page's Evaluate box's, and a Mac's bundled copy has it off.
function questionOf(evaluator) {
  const q = live(evaluator?.questions).find((x) => x.id === TRAP_QUESTION);
  if (!q || q.on === false || !filled(q.text) || q.kind !== "pick") return null;
  const options = live(q.options).filter((o) => isId(o.id));
  const names = options.map((o) => str(o.name).trim());
  if (names.length < 2 || names.some((n) => n === "") || new Set(names).size !== names.length) return null;
  return {
    id: TRAP_QUESTION,
    instructions: q.text,
    kind: "pick",
    options: options.map((o) => ({ id: o.id, name: o.name, ...(filled(o.description) ? { description: o.description } : {}) })),
  };
}

// The most likely option Jev gives, among those asked, and whether it is sure.
export function suggestionFrom(question, answers) {
  const a = (Array.isArray(answers) ? answers : []).find((x) => x?.id === TRAP_QUESTION);
  if (!a) return null;
  const asked = new Set(question.options.map((o) => o.id));
  let best = null;
  for (const o of Array.isArray(a.probabilities) ? a.probabilities : []) {
    if (asked.has(o?.id) && typeof o.p === "number" && (!best || o.p > best.p)) best = o;
  }
  if (!best && asked.has(a.choice) && typeof a.p === "number") best = { id: a.choice, p: a.p };
  return best ? { option: best.id, sure: best.p >= SURE_FROM } : null;
}

// A thought asked about is known by its record and its words, so new words are a new
// question.
const keyOf = (r) => `${r.id}:${r.thought}`;

// Asks about every thought of today's thought records that is written, not being typed,
// and has no trap chosen and no suggestion, once each: a thought being asked, or whose ask
// failed since the page loaded, is not asked again until the next load. Earlier days are
// read only and are not asked about.
function suggest(context, enqueue) {
  if (typeof context.ask !== "function") return;
  const question = questionOf(context.evaluator);
  if (!question) return;
  for (const r of context.thoughtRecords.values()) {
    if (!visible(r) || (context.today != null && r.day !== context.today)) continue;
    if (!filled(r.thought) || r.trap !== null || r.suggestion !== null || context.typing.has(r.id)) continue;
    const key = keyOf(r);
    if (context.asked.has(key)) continue;
    context.asked.set(key, "asking");
    const { id, thought } = r;
    const payload = { state: { thought }, questions: [question] };
    enqueue(({ self }) =>
      Promise.resolve()
        .then(() => context.ask("llm", "decide", payload))
        .catch(() => ({ error: "unavailable" }))
        .then((reply) => self.send({ type: "_decided", id, thought, key, question, reply })),
    );
  }
}

// An answer is written only onto the thought record it was asked about, while its thought
// has those words, no trap is chosen and there is no suggestion. Writing it is not a step:
// the record keeps the step that last wrote it, so Undo still applies.
function decided(context, event, enqueue) {
  const found = event.reply && !event.reply.error ? suggestionFrom(event.question, event.reply.answers) : null;
  if (!found) {
    context.asked.set(event.key, "failed");
    return;
  }
  context.asked.delete(event.key);
  const r = context.thoughtRecords.get(event.id);
  if (!visible(r) || r.thought !== event.thought || r.trap !== null || r.suggestion !== null) return;
  commit(context, enqueue, { ...r, suggestion: found });
}

// --- Loading ------------------------------------------------------------------------------

// A query or gesture that arrived before the store loaded, replayed in order.
function flush(context, message, enqueue) {
  if (message.type === "list?") replyList(context, message.payload.day, message.reply);
  else if (message.type === "thought-record.saved") applySave(context, message, enqueue);
  else if (message.type === "step.undone" || message.type === "step.redone") applyStep(context, message, enqueue);
}

const queue = assign({ queued: ({ context, event }) => [...context.queued, event] });
const QUEUED = Object.fromEntries(
  ["list?", "thought-record.saved", "step.undone", "step.redone"].map((t) => [t, { actions: queue }]),
);

// The pause the network waits for after a change (5), so a run of edits drains once.
const SYNC_IDLE_MS = 2000;

const ready = (context, enqueue) => {
  for (const message of context.queued) flush(context, message, enqueue);
  enqueue.assign({ queued: [] });
  if (context.userId) enqueue.raise({ type: "_sync", pull: true });
  suggest(context, enqueue);
};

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
// every thought record it holds first: when it already holds one that is not deleted, this
// copy is emptied, outbox included, and the pull from 0 brings the account's. When it
// holds none, every thought record is queued for it on the version it holds, which the
// server adopts on first insert, and the cursor goes back to 0. A tombstone is not sent:
// the account never had the record, so there is nothing to delete. The mark is cleared
// only once every row is stored in the outbox, so a reload midway sends the copy again
// (coalesced by id) rather than losing it; when the account cannot be asked (offline), the
// mark stays and the next load decides. A mark left by a change of account that was called
// off names the account still signed in, and is only cleared.
async function keepFor(store, from, userId, api) {
  if (!from) return;
  if (from !== userId) {
    let held;
    try {
      held = api ? await api.pull(0) : null;
    } catch {
      held = null;
    }
    if (!Array.isArray(held?.thoughtRecords)) return;
    if (held.thoughtRecords.some((r) => isId(r?.id) && !r.deleted)) {
      await store.empty();
      await store.metaPut("userId", userId);
    } else {
      const [records, outbox] = await Promise.all([store.all(), store.outboxAll()]);
      const queued = new Set(outbox.map((row) => row.id));
      for (const r of records.filter((r) => isId(r?.id) && isDay(r?.day)).map(toRecord)) {
        if (r.deleted || queued.has(r.id)) continue;
        await store.outboxPut(outboxRow(r, r.version));
      }
    }
    await store.metaPut("cursor", 0);
  }
  await store.metaPut("adopt", null);
}

// The evaluator heard of is newer than the one the load asked for, which the bus holds
// news for until it is answered (4.2).
const evaluatorChanged = assign({
  evaluator: ({ context, event }) => (event.evaluator?.id === TRAPS ? trapsOf(event.evaluator) : context.evaluator),
  evaluatorHeard: ({ context, event }) => context.evaluatorHeard || event.evaluator?.id === TRAPS,
});
const evaluatorDeleted = assign({
  evaluator: ({ context, event }) => (event.id === TRAPS ? null : context.evaluator),
  evaluatorHeard: ({ context, event }) => context.evaluatorHeard || event.id === TRAPS,
});

export const machine = setup({
  guards: {
    syncable: ({ context }) => Boolean(context.userId) && context.api != null,
    needed: ({ context, event }) => Boolean(event.pull) || context.outbox.size > 0 || context.leaving,
    // The browser is changing account (12): empty the local copy once nothing is left
    // to upload.
    leftover: ({ context }) => context.leaving && context.outbox.size === 0,
  },
  actors: {
    load: fromPromise(async ({ input }) => {
      const { store, ask, api } = input;
      await claim(store, ask, api);
      const [thoughtRecords, outbox, cursor, userId, journal, evaluators] = await Promise.all([
        store.all(),
        store.outboxAll(),
        store.metaGet("cursor"),
        store.metaGet("userId"),
        // Which day is today, for an Undo (12) and for what is asked about: a page without
        // the journal answers nothing.
        ask ? ask("journal", "read", {}).catch(() => null) : null,
        // The Thinking traps evaluator, listed only while the feature is shown (3.1).
        ask ? ask("evaluators", "list", {}).catch(() => null) : null,
      ]);
      const list = Array.isArray(evaluators?.evaluators) ? evaluators.evaluators : [];
      return {
        thoughtRecords,
        outbox,
        cursor: cursor ?? 0,
        userId: userId ?? null,
        today: todayFrom(journal),
        evaluator: trapsOf(list.find((r) => r?.id === TRAPS)),
      };
    }),
    // Missing (a Node test) is treated as signed out, so the fact still works headless.
    session: fromPromise(({ input }) => (input.ask ? input.ask("session", "read", {}) : Promise.resolve({ userId: null }))),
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
        acks.push(result);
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
      return { acks, pulled: pulled.thoughtRecords, newCursor: pulled.cursor };
    }),
  },
}).createMachine({
  id: "thought-records",
  meta: {
    description:
      "Owns the thought records kept with the journal's days. A thought record is one worksheet " +
      "from cognitive behavioral therapy, as in Feeling Good by David Burns: the situation, the " +
      "automatic thought, the feeling it brought and how strong it was from 0 to 100 in steps of " +
      "5, the thinking trap the thought falls into, a balanced thought, and how strong the same " +
      "feeling is after it. Each one names its journal day by date and keeps that day for good. " +
      "`thought-records: list` answers one day's thought records, or every day's when no day is " +
      "given, oldest first. A thought of today's thought records that is written, that the user " +
      "has left (a save names its box finished, or the page was loaded since), and that has no " +
      "trap chosen and no suggestion is asked about once: the fact finds the built-in Thinking " +
      "traps evaluator and its one pick question by their fixed ids and asks that question in " +
      "one `llm: decide` request with the thought's words as the state. The most likely option " +
      "is the suggestion, sure at 75% or more and Not sure below. When the question is switched " +
      "off, emptied, no longer a pick question, or the evaluator is not listed (the feature " +
      "hidden), nothing is asked; the evaluator's own switch is not read, because it belongs to " +
      "a try page's Evaluate box. Changing the thought drops its suggestion, so the new words " +
      "are asked about again; the suggestion stays while the thought is the same, also once a " +
      "trap is chosen, and a view shows it only while none is. A trap the user chose is final " +
      "and its thought is never asked about. An error, such as no key or being offline, leaves " +
      "the thought without a suggestion until the next load; earlier days are not asked about. " +
      "Writing a suggestion is not a step and Undo never removes one. A thought record with " +
      "nothing written, picked, rated or chosen is not kept, and a save that empties every " +
      "part of a kept one deletes it at once; its tombstone keeps what it had. Every change the " +
      "user makes is a step Undo and Redo reverse (section 12): one stretch of typing in one " +
      "thought record, from its first save until a save names boxes the user finished; each " +
      "feeling picked or rated and each trap chosen; and a delete, which asks for the short " +
      "notice. Undo of a new thought record's first step deletes it, and a deleted one comes " +
      "back with a restore write the server accepts. A step compares only the user's own parts: " +
      "it is refused when those were written since by anything else, and when its journal day " +
      "has closed, which it learns from the journal. It works signed out, numbering versions " +
      "itself, and syncs to the account when signed in (section 5); signing in uploads every " +
      "thought record with its history. The last write wins, so two devices never conflict, " +
      "and a deleted thought record is kept as a tombstone, which always wins.",
    kind: "fact",
    shape: "replicated",
    emits: ["thought-record.changed", "thought-record.deleted", "step.recorded", "step.settled"],
    owns: "the thought records kept with each journal day",
    steps: { "thought-record.saved": "step" },
    asks: ["session: read", "journal: read", "evaluators: list", "llm: decide"],
  },
  context: ({ input }) => ({
    thoughtRecords: new Map(),
    outbox: new Map(),
    store: input.store,
    api: input.api,
    ask: input.ask,
    mint: input.mint ?? ulid,
    // Today's journal day, from the journal (13); null until it says, or on a page without it.
    today: null,
    // The Thinking traps evaluator as last listed or announced; null while it is not listed.
    evaluator: null,
    evaluatorHeard: false,
    // Each thought asked about since the page loaded, by keyOf: "asking" while the ask is
    // open, "failed" when it brought no suggestion. Kept in memory only.
    asked: new Map(),
    // The ids of the thought records whose thought this tab is typing, not yet finished.
    // Kept in memory only, so after a load every thought counts as left.
    typing: new Set(),
    // The stretch of typing still open (12, Undo): { step, id, before }, the step's id, the
    // thought record typed in and how it was before the stretch; null when none is.
    stretch: null,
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
  // While loading, only whether the browser is leaving, today and the evaluator are kept
  // (12); the rest of the news is read from session once the store is loaded.
  on: {
    "session.changed": {
      actions: assign({ leaving: ({ event }) => event.leaving === true, keep: ({ event }) => event.leaving === true && event.keep === true }),
    },
    "journal.changed": { actions: assign({ today: ({ context, event }) => todayFrom(event) ?? context.today }) },
    "evaluator.changed": { actions: evaluatorChanged },
    "evaluator.deleted": { actions: evaluatorDeleted },
    _decided: { actions: enqueueActions(({ context, event, enqueue }) => decided(context, event, enqueue)) },
  },
  initial: "loading",
  states: {
    loading: {
      invoke: {
        src: "load",
        input: ({ context }) => ({ store: context.store, ask: context.ask, api: context.api }),
        onDone: {
          target: "checkingSession",
          actions: assign({
            thoughtRecords: ({ event }) =>
              new Map(event.output.thoughtRecords.filter((r) => isId(r?.id) && isDay(r?.day)).map((r) => [r.id, toRecord(r)])),
            outbox: ({ event }) => new Map(event.output.outbox.map((row) => [row.id, row])),
            cursor: ({ event }) => event.output.cursor,
            userId: ({ event }) => event.output.userId,
            today: ({ context, event }) => context.today ?? event.output.today,
            evaluator: ({ context, event }) => (context.evaluatorHeard ? context.evaluator : event.output.evaluator),
          }),
        },
        onError: {
          target: "failed",
          actions: enqueueActions(({ context, enqueue }) => {
            for (const message of context.queued) if (message.type === "list?") message.reply({ thoughtRecords: [] });
            enqueue.assign({ queued: [] });
          }),
        },
      },
      on: QUEUED,
    },
    // The store is loaded; confirm who is signed in before flushing, so a change is made
    // with the right signed-out or signed-in rule.
    checkingSession: {
      invoke: {
        src: "session",
        input: ({ context }) => ({ ask: context.ask }),
        onDone: {
          target: "ready.idle",
          actions: enqueueActions(({ context, event, enqueue }) => {
            context.userId = event.output?.userId ?? null;
            enqueue.assign({ userId: context.userId });
            ready(context, enqueue);
          }),
        },
        onError: {
          target: "ready.idle",
          actions: enqueueActions(({ context, enqueue }) => ready(context, enqueue)),
        },
      },
      on: QUEUED,
    },
    ready: {
      initial: "idle",
      on: {
        "list?": { actions: ({ context, event }) => replyList(context, event.payload.day, event.reply) },
        "thought-record.saved": { actions: enqueueActions(({ context, event, enqueue }) => applySave(context, event, enqueue)) },
        "step.undone": { actions: enqueueActions(({ context, event, enqueue }) => applyStep(context, event, enqueue)) },
        "step.redone": { actions: enqueueActions(({ context, event, enqueue }) => applyStep(context, event, enqueue)) },
        "journal.changed": {
          actions: enqueueActions(({ context, event, enqueue }) => {
            context.today = todayFrom(event) ?? context.today;
            enqueue.assign({ today: context.today });
            suggest(context, enqueue);
          }),
        },
        "evaluator.changed": {
          actions: enqueueActions(({ context, event, enqueue }) => {
            if (event.evaluator?.id !== TRAPS) return;
            context.evaluator = trapsOf(event.evaluator);
            enqueue.assign({ evaluator: context.evaluator, evaluatorHeard: true });
            suggest(context, enqueue);
          }),
        },
        "evaluator.deleted": { actions: evaluatorDeleted },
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
            for (const r of context.thoughtRecords.values()) {
              if (context.outbox.has(r.id)) continue;
              const row = outboxRow(r, r.version);
              context.outbox.set(r.id, row);
              enqueue(() => context.store.outboxPut(row).catch(() => {}));
            }
            enqueue.raise({ type: "_sync", pull: true });
            // An ask that failed signed out may succeed now.
            for (const [key, state] of context.asked) if (state === "failed") context.asked.delete(key);
            context.userId = userId;
            suggest(context, enqueue);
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
        "list?": { actions: ({ event }) => event.reply({ thoughtRecords: [] }) },
      },
    },
  },
});

// Adopt one record the server holds: its content and version. A record whose own fields
// are those held here keeps the step that wrote them, so a suggestion written elsewhere
// never refuses an Undo. Announced as a change or, for a tombstone of a thought record
// this tab was showing, as gone.
function adopt(context, server, enqueue) {
  const held = context.thoughtRecords.get(server.id);
  const r = toRecord(server);
  const kept = held?.step && sameOwn(held, r) ? { ...r, step: held.step } : r;
  context.thoughtRecords.set(kept.id, kept);
  enqueue(() => context.store.put(kept).catch(() => {}));
  if (kept.deleted) {
    if (visible(held)) enqueue.emit({ type: "thought-record.deleted", id: kept.id, day: kept.day });
  } else {
    enqueue.emit({ type: "thought-record.changed", thoughtRecord: announce(context, kept) });
  }
}

// Apply a sync's summary: adopt acknowledged and pulled records, advance the cursor, and
// drop the session on a 401.
function applySync(context, output, enqueue) {
  const { acks = [], pulled = [], newCursor, authFailed } = output;

  for (const ack of acks) {
    if (!isId(ack?.id)) continue;
    const row = context.outbox.get(ack.id);
    const held = context.thoughtRecords.get(ack.id);
    // The server holds a tombstone (a delete always wins, 5): the thought record is gone here too.
    if (ack.deleted) {
      context.outbox.delete(ack.id);
      enqueue(() => context.store.outboxDelete(ack.id).catch(() => {}));
      // This browser's own delete keeps the step that made it, so it can still be undone.
      if (held?.deleted && same(held, toRecord(ack))) {
        const r = { ...held, version: ack.version };
        context.thoughtRecords.set(r.id, r);
        enqueue(() => context.store.put(r).catch(() => {}));
      } else adopt(context, ack, enqueue);
      continue;
    }
    // A newer edit made during the sync leaves a newer row, which stays pending on the
    // acknowledged version; otherwise the row is drained.
    const drained = row && same(toRecord({ ...ack, ...row }), toRecord(ack));
    if (drained) {
      context.outbox.delete(ack.id);
      enqueue(() => context.store.outboxDelete(ack.id).catch(() => {}));
    } else if (row) {
      const advanced = { ...row, baseVersion: ack.version };
      context.outbox.set(ack.id, advanced);
      enqueue(() => context.store.outboxPut(advanced).catch(() => {}));
    }
    // Keep the latest local content (a mid-sync edit), take the server's version.
    const r = held ? { ...held, version: ack.version } : toRecord(ack);
    context.thoughtRecords.set(r.id, r);
    enqueue(() => context.store.put(r).catch(() => {}));
    if (visible(r)) enqueue.emit({ type: "thought-record.changed", thoughtRecord: announce(context, r) });
  }

  for (const server of pulled ?? []) {
    if (!isId(server?.id) || !isDay(server?.day)) continue;
    const current = context.thoughtRecords.get(server.id);
    if (current && server.version <= current.version) continue;
    // A local change not yet sent is the later write, so it wins (last write wins) and is
    // sent at the next drain; a delete there always wins (5). Otherwise a live copy of a
    // local tombstone at a higher version is a restore write made elsewhere (5).
    if (context.outbox.has(server.id) && !server.deleted) continue;
    if (server.deleted && context.outbox.has(server.id)) {
      context.outbox.delete(server.id);
      enqueue(() => context.store.outboxDelete(server.id).catch(() => {}));
    }
    if (server.deleted && !current) {
      const r = toRecord(server);
      context.thoughtRecords.set(r.id, r);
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
  suggest(context, enqueue);
}
