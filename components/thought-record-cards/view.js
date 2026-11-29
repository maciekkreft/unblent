import { LitElement, html, css, nothing, render } from "lit";
import { mount, unmount, ask, send } from "bus";
import { ulid } from "ulid";
import { icon } from "icons";
import { EditorState, Compartment, Prec, Annotation } from "@codemirror/state";
import { EditorView, placeholder } from "@codemirror/view";
import { Vim, getCM } from "@replit/codemirror-vim";
import { baseExtensions, setVim, paragraphs, toRegister } from "editor";
import { machine, writable, rowAction, rowTarget, boxEdge, chipMove, trapField, cardOf, pickerId } from "./machine.js";
import saved from "./events/thought-record.saved.json" with { type: "json" };
import add from "./commands/add.json" with { type: "json" };

// The view sits in journal-entry's slot, under the day's text inside its scrolling page
// (the product page nests it), so it scrolls with the day it is about.

// The three boxes are CodeMirror editors, one each, built on the editor kit (10), so they
// take Vim's keys when the "Vim keys" preference (12) is on and make paragraphs on Enter.
// The feeling is two emotion pickers this view draws (8), named by ids it gives them; the
// page loads their view.js, and what they announce comes back through emotion.picked.

// The box grows with what is written, from two lines; its frame is drawn around it by
// .box, so the theme draws none. Only what differs from the kit's theme, which yields.
const boxTheme = EditorView.theme({
  "&": { flex: "1" },
  ".cm-content": {
    padding: "var(--space-xs) var(--space-sm)",
    minHeight: "calc(var(--text-sm) * var(--leading-normal) * 2)",
  },
  ".cm-line": { fontSize: "var(--text-sm)" },
});

// A box's text set from the draft rather than typed, which is not sent back as an edit.
const fromDraft = Annotation.define();

const BOXES = {
  situation: { label: "Situation", hint: "What happened? Where, when, with whom." },
  thought: { label: "Automatic thought", hint: "What went through your mind?" },
  balanced: { label: "Balanced thought", hint: "What is a fairer way to see it?" },
};

// A box on a day that cannot be written is shown, not edited (writable); it takes no
// focus, so the sheet's own keydown folds it on Escape.
const readOnly = (spec) => (spec.read ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [placeholder(spec.hint)]);

// Which thought records are unfolded, per day, kept across reloads (3.1): the view's own
// UI state under a key named for the component, so it follows the browser, not the
// account, and losing it only folds the sheets. Only the days still listed are kept, so
// the key does not grow. A browser refusing storage reads nothing and drops the write.
const KEY = "thought-record-cards.unfolded";
const readAll = () => {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
};
const unfolded = {
  read(day) {
    const ids = readAll()[day];
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  },
  write(day, ids) {
    try {
      const all = readAll();
      if (JSON.stringify(all[day] ?? []) === JSON.stringify(ids)) return;
      if (ids.length) all[day] = ids;
      else delete all[day];
      if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all));
      else localStorage.removeItem(KEY);
    } catch {
      // No persistence available; the sheets fold on reload.
    }
  },
};

const pct = (n) => (n == null ? "–" : `${n}%`);

// Section 10: a reactive controller is the home for attaching an actor to a view.
class ActorController {
  constructor(host) {
    this.host = host;
    host.addController(this);
  }

  hostConnected() {
    this.actor = mount(machine, {
      // Vim's registers are one per page, so text put there is what any editor's p pastes.
      input: {
        ask: (target, name, payload) => ask(machine, target, name, payload),
        send: (target, name, payload) => send(machine, target, name, payload),
        mint: ulid,
        now: () => Date.now(),
        unfolded,
        pushRegister: toRegister,
      },
      events: { "thought-record.saved": saved },
      commands: { add },
    });
    this.subscription = this.actor.subscribe((snapshot) => {
      // Only once the day's thought records are in, so the empty start does not forget them.
      if (snapshot.matches("ready")) unfolded.write(snapshot.context.day, snapshot.context.drafts.map((d) => d.id));
      this.host.requestUpdate();
    });
  }

  hostDisconnected() {
    this.subscription?.unsubscribe();
    unmount(this.actor);
  }

  get snapshot() {
    return this.actor?.getSnapshot();
  }

  send(event) {
    this.actor?.send(event);
  }
}

class ThoughtRecordCards extends LitElement {
  static styles = css`
    :host {
      display: block;
      container-type: inline-size;
      color: var(--color-body);
    }
    /* The page around spaces what it holds with a gap, so a day without a thought record
       must take no place in it at all. */
    :host([idle]) {
      display: none;
    }
    section {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);
      padding-top: var(--space-md);
      border-top: var(--border-width) solid var(--color-border);
    }
    section:focus {
      outline: none;
    }
    button {
      appearance: none;
      font: inherit;
      font-size: var(--text-sm);
      cursor: pointer;
      color: var(--color-ink);
      background: var(--color-canvas);
      border: var(--border-width) solid var(--color-border-strong);
    }
    button:focus-visible {
      outline: none;
      box-shadow: var(--focus-ring);
    }
    .list {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);
    }
    .cap {
      font-size: var(--text-caption);
      font-weight: var(--weight-semibold);
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--color-body-mid);
    }
    /* The folded card, read, not typed into. The press target is a button, so what it
       holds is spans, drawn as blocks. */
    .card {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);
      width: 100%;
      box-sizing: border-box;
      text-align: left;
      padding: var(--space-sm) var(--space-md);
      border-color: var(--color-border);
      border-radius: var(--radius-md);
      color: var(--color-body);
      font-size: var(--text-body);
      overflow-wrap: anywhere;
    }
    .card:hover {
      border-color: var(--color-border-strong);
      background: var(--color-surface-hover);
    }
    .card .cap {
      color: var(--color-accent-active);
    }
    .item {
      display: flex;
      flex-direction: column;
      gap: var(--space-2xs);
      white-space: pre-line;
    }
    .item .l {
      color: var(--color-ink);
    }
    .item .r {
      font-size: var(--text-sm);
      color: var(--color-body-mid);
    }
    .shift {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-xs);
      font-size: var(--text-sm);
      color: var(--color-body);
      font-variant-numeric: tabular-nums;
    }
    .shift b {
      color: var(--color-ink);
      font-weight: var(--weight-semibold);
    }
    .shift b.down {
      color: var(--color-success);
    }
    .sheet {
      display: flex;
      flex-direction: column;
      gap: var(--space-md);
      padding: var(--space-md);
      border: var(--border-width) solid var(--color-border-strong);
      border-radius: var(--radius-md);
      background: var(--color-canvas);
    }
    .two {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: var(--space-md);
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: var(--space-xs);
      min-width: 0;
    }
    /* CodeMirror owns everything inside .box; the frame is drawn here, around it. */
    .box {
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      width: 100%;
      min-width: 0;
      background: var(--color-canvas);
      border: var(--border-width) solid var(--color-border);
      border-radius: var(--radius-sm);
      cursor: text;
    }
    .box:focus-within {
      box-shadow: var(--focus-ring);
    }
    /* An earlier day's sheet is read, not written: no frame or text cursor invites typing. */
    .sheet.read .box {
      border-color: transparent;
      background: var(--color-canvas-soft);
      cursor: default;
    }
    ::selection {
      background: var(--color-accent-selection);
    }
    .said {
      font-size: var(--text-sm);
      color: var(--color-ink);
      font-variant-numeric: tabular-nums;
    }
    .hint {
      font-size: var(--text-caption);
      color: var(--color-body-mid);
    }
    /* The trap chips: the evaluator's pick options, with matrix-sheet's tags. */
    .traps {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-xs);
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: var(--space-xs);
      padding: var(--space-xs) var(--space-sm);
      border-radius: var(--radius-full);
      border-color: var(--color-border);
      color: var(--color-body);
    }
    .chip:hover {
      background: var(--color-surface-hover);
    }
    .chip.sugg {
      border-color: var(--color-accent);
      color: var(--color-ink);
      background: var(--color-accent-subtle);
    }
    .chip.sugg.unsure {
      border-style: dashed;
    }
    .chip.picked {
      background: var(--color-accent);
      border-color: var(--color-accent);
      color: var(--color-accent-text);
    }
    .tag {
      font-size: var(--text-caption);
      line-height: var(--leading-tight);
      color: var(--color-body-mid);
      padding: 0 var(--space-xs);
      border: var(--border-width) solid var(--color-border-strong);
      border-radius: var(--radius-full);
      background: var(--color-canvas);
      white-space: nowrap;
    }
    .tag.unsure {
      border-style: dashed;
      color: var(--color-mute);
    }
    .why {
      font-size: var(--text-sm);
      color: var(--color-body);
      padding: var(--space-sm);
      background: var(--color-canvas-soft);
      border-radius: var(--radius-sm);
    }
    .why b {
      color: var(--color-ink);
      font-weight: var(--weight-semibold);
    }
    .foot {
      display: flex;
      align-items: center;
    }
    .buttons {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: var(--space-sm);
      margin-left: auto;
    }
    .buttons button {
      padding: var(--space-xs) var(--space-md);
      border-radius: var(--radius-md);
    }
    .buttons button:hover {
      background: var(--color-surface-hover);
    }
    .buttons .done {
      background: var(--color-accent);
      border-color: var(--color-accent);
      color: var(--color-accent-text);
    }
    .buttons .done:hover {
      background: var(--color-accent-hover);
    }
    .empty {
      margin: 0;
      font-size: var(--text-sm);
      color: var(--color-body-mid);
    }
    /* A narrow page (a phone, or a narrow stage): the situation stands over the thought. */
    @container (width < 34rem) {
      .two {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `;

  #actor = new ActorController(this);

  // Where the keyboard goes once the next render lands: a box of the open sheet or a card
  // folded from it. Kept here because the elements exist only after render.
  #focusNext = null;
  // The last add the keyboard was given for.
  #landed = 0;
  // Whether the keyboard was inside before this render, and whether the last thing the user
  // did here was a press: after a press nothing moves, as a keyboard moved onto text would
  // come up on a phone. On the host while capturing, because a box keeps some keys to itself.
  #holding = false;
  #byPress = false;

  constructor() {
    super();
    this.addEventListener("keydown", () => { this.#byPress = false; }, true);
    this.addEventListener("pointerdown", () => { this.#byPress = true; }, true);
  }

  // The editors of the open sheets by key ("<id>:<field>"), each with the region it is
  // drawn in; and what the last render asked of each box.
  #boxes = new Map();
  #wanted = new Map();
  // The emotion pickers by key ("<id>:before" or "<id>:after"), each drawn into a holder of
  // its own, so a picker keeps its id, and its actor its address (4.1), when Lit draws a
  // sheet above it away; and what the last render asked of each.
  #pickers = new Map();
  #wantedPickers = new Map();

  willUpdate() {
    this.#holding = this.matches(":focus-within");
    const snapshot = this.#actor.snapshot;
    this.toggleAttribute("idle", !snapshot || !(snapshot.matches("failed") || this.#items(snapshot.context).length));
  }

  updated() {
    this.#syncBoxes();
    this.#syncPickers();
    const context = this.#actor.snapshot?.context;
    if (context && context.landing !== this.#landed) {
      this.#landed = context.landing;
      this.#focusNext = `.box[data-key="${context.drafts.at(-1)?.id}:situation"]`;
    }
    if (this.#focusNext) {
      const target = this.renderRoot.querySelector(this.#focusNext);
      this.#focusNext = null;
      const box = [...this.#boxes.values()].find((b) => b.region === target);
      if (box) this.#focusBox(box);
      else if (target) this.#focusRow(target);
    }
    // What held the keyboard went (one left empty, a delete, an Undo).
    if (this.#holding && !this.#byPress && !this.matches(":focus-within")) this.#actor.send({ type: "_handBack" });
  }

  // A box opened by the add command or from a card takes the keyboard in Vim's insert mode
  // when Vim keys is on, so the first key typed is text. The editor takes focus without
  // scrolling, and the sheet may stand below the fold.
  #focusBox(box) {
    box.view.focus();
    box.region.scrollIntoView({ block: "nearest" });
    const cm = box.vimOn ? getCM(box.view) : null;
    if (cm && cm.state?.vim?.insertMode !== true) Vim.handleKey(cm, "i", "user");
  }

  // Escape (12): with Vim on, an Escape in insert or visual mode is Vim's, back to normal
  // mode; any other folds the sheet like Done. A keydown handler at Prec.highest, not a
  // keymap, because the Vim plugin's handler runs before every keymap and would take it.
  // The key never reaches what is around the box, so nothing there acts on it too.
  #keys(id, field) {
    return Prec.highest(
      EditorView.domEventHandlers({
        keydown: (event, view) => {
          if (this.#boxEdge(event, view, id, field)) return true;
          if (event.key !== "Escape" || event.isComposing) return false;
          event.stopPropagation();
          const box = this.#boxes.get(`${id}:${field}`);
          const mode = box?.vimOn ? getCM(view)?.state?.vim : null;
          if (mode?.insertMode || mode?.visualMode) return false;
          event.preventDefault();
          this.#done(id);
          return true;
        },
      }),
    );
  }

  // j on a box's last line or k on its first, in Vim's normal mode, moves on to the next
  // or the previous box of the sheet in the order shown, and past its last or first box to
  // the row after or before the sheet (12, "Vim keys").
  #boxEdge(event, view, id, field) {
    const box = this.#boxes.get(`${id}:${field}`);
    if (!box?.vimOn) return false;
    const line = view.state.doc.lineAt(view.state.selection.main.head).number;
    // A box's first and last lines count even when blank: the editor kit stops on them
    // (10), so dd can remove them before j or k leaves the box.
    const step = boxEdge(event, getCM(view)?.state?.vim, line, { first: 1, last: view.state.doc.lines });
    if (!step) return false;
    const sheet = box.region.closest(".sheet");
    const regions = [...sheet.querySelectorAll(".box[data-key]")];
    const next = regions[regions.indexOf(box.region) + (step === "down" ? 1 : -1)];
    const to = next && this.#boxes.get(next.dataset.key);
    if (to) this.#landIn(to, step === "down" ? "first" : "last");
    else {
      const rows = this.#rows();
      const at = rows.indexOf(sheet) + (step === "down" ? 1 : -1);
      if (at < 0 || at >= rows.length) {
        // Past either end the move is the page's (journal-entry moves on from there), but a
        // key in a box is the box's text to the page, so it is handed on from the host.
        this.dispatchEvent(new KeyboardEvent("keydown", { key: event.key, bubbles: true, composed: true }));
      } else this.#focusRow(rows[at], step === "down" ? "first" : "last");
    }
    event.preventDefault();
    return true;
  }

  // A box takes the keyboard in Vim's normal mode, at the start of its first line or of
  // its last.
  #landIn(box, edge) {
    const { doc } = box.view.state;
    box.view.focus();
    const n = edge === "first" ? 1 : doc.lines;
    box.view.dispatch({ selection: { anchor: doc.line(n).from }, scrollIntoView: true });
  }

  // The rows of the list, in the order shown: cards and open sheets.
  #rows() {
    return [...(this.renderRoot?.querySelectorAll(".list > *") ?? [])];
  }

  // A card takes the keyboard itself; an open sheet in its first box (its last, coming
  // from below), or on Close when its boxes take no keyboard.
  #focusRow(row, edge = "first") {
    if (!row.classList.contains("sheet")) return row.focus();
    const regions = [...row.querySelectorAll(".box[data-key]")];
    const region = edge === "first" ? regions[0] : regions.at(-1);
    const box = region && this.#boxes.get(region.dataset.key);
    if (box && !box.readOn) this.#landIn(box, edge);
    else row.querySelector(".close, .done")?.focus();
  }

  // A page that nests the cards hands them the keyboard by the host (journal-entry, with
  // Vim keys): the first row, or the last when it comes from below. With no row it stays
  // where it was, so the entry passes this view over.
  focus(options) {
    const rows = this.#rows();
    const row = options?.from === "below" ? rows.at(-1) : rows[0];
    if (row) this.#focusRow(row, options?.from === "below" ? "last" : "first");
  }

  // The list's keys (12, "Vim keys"), on a card or a sheet's button; a box decides its own
  // (#boxEdge), and so do a picker's field and slider. gg is two presses, so a first g
  // waits a moment for the second, as in the other lists. A move past either end is not
  // used here, so it bubbles on to the page around.
  #gAt = 0;
  #rowKey = (event) => {
    if (event.defaultPrevented) return;
    const target = event.composedPath()[0];
    if (target?.isContentEditable || ["INPUT", "TEXTAREA"].includes(target?.tagName)) return;
    const context = this.#actor.snapshot?.context;
    const afterG = event.key === "g" && Date.now() - this.#gAt < 1000;
    const action = rowAction(event, context?.vimKeys === true, afterG);
    this.#gAt = action === "g" ? Date.now() : 0;
    if (!action) return;
    if (action === "g") return event.preventDefault();
    if (action === "add") {
      if (!writable(context) || !this.#actor.snapshot.matches("ready")) return;
      event.preventDefault();
      return this.#add();
    }
    const rows = this.#rows();
    const at = rows.findIndex((r) => r.contains(target));
    const to = rowTarget(action, at, rows.length);
    if (to === null || to === "leave") return;
    event.preventDefault();
    this.#focusRow(rows[to], action === "up" ? "last" : "first");
  };

  // ← and →, and h and l with Vim keys on, move along the trap chips; the chip under the
  // keyboard is the one Tab reaches next time.
  #chipKey = (event) => {
    const by = chipMove(event, this.#actor.snapshot?.context.vimKeys === true);
    const from = event.target.closest?.(".chip");
    if (!by || !from) return;
    event.preventDefault();
    event.stopPropagation();
    const chips = [...from.parentElement.querySelectorAll(".chip")];
    const to = chips[chips.indexOf(from) + by];
    if (!to) return;
    for (const chip of chips) chip.tabIndex = chip === to ? 0 : -1;
    to.focus();
  };

  #extensions(key, spec, vimOn) {
    const { id, field } = spec;
    return [
      this.#keys(id, field),
      ...baseExtensions({ vim: vimOn }),
      paragraphs({ box: (into, ticked) => render(ticked ? icon("check-square") : icon("square"), into) }),
      boxTheme,
      this.#boxes.get(key).read.of(readOnly(spec)),
      EditorView.contentAttributes.of({ "aria-label": spec.label }),
      EditorView.updateListener.of((update) => {
        if (update.transactions.every((t) => t.annotation(fromDraft))) return;
        if (update.docChanged) this.#actor.send({ type: "_edit", id, field, value: update.state.doc.toString() });
      }),
      EditorView.domEventHandlers({ blur: () => this.#actor.send({ type: "_blur", id, field }) }),
    ];
  }

  // Editors are made when a sheet opens and dropped when it folds; an open one follows its
  // draft text (a change from the fact while nothing waits to save) and Vim. Lit draws the
  // list by position, so when a sheet above folds, an editor moves to the region now drawn
  // for it rather than being made again.
  #syncBoxes() {
    const vimOn = this.#actor.snapshot?.context.vimKeys === true;
    const regions = new Map([...this.renderRoot.querySelectorAll(".box[data-key]")].map((r) => [r.dataset.key, r]));
    for (const [key, box] of this.#boxes) {
      const region = regions.get(key);
      if (!region) {
        box.view.destroy();
        this.#boxes.delete(key);
      } else if (region !== box.region || box.view.dom.parentNode !== region) {
        region.replaceChildren(box.view.dom);
        box.region = region;
      }
    }
    for (const [key, region] of regions) {
      const spec = this.#wanted.get(key);
      if (!spec) continue;
      let box = this.#boxes.get(key);
      if (!box) {
        region.replaceChildren();
        box = { region, vimOn, read: new Compartment(), readOn: spec.read };
        this.#boxes.set(key, box);
        box.view = new EditorView({
          parent: region,
          // Shadow DOM: CodeMirror reads the selection through the root and mounts its
          // stylesheet there (7.5), so it must know the shadow root.
          root: this.renderRoot,
          state: EditorState.create({ doc: spec.text, extensions: this.#extensions(key, spec, vimOn) }),
        });
        continue;
      }
      const effects = [];
      box.vimOn = vimOn;
      setVim(box.view, vimOn);
      // Yesterday's sheet open as the journal's day ends at 2:00 turns read only in place.
      if (box.readOn !== spec.read) {
        box.readOn = spec.read;
        effects.push(box.read.reconfigure(readOnly(spec)));
      }
      const doc = box.view.state.doc.toString();
      const changes = doc === spec.text ? undefined : { from: 0, to: doc.length, insert: spec.text };
      if (changes || effects.length) box.view.dispatch({ changes, effects, annotations: changes ? fromDraft.of(true) : undefined });
    }
  }

  // Each picker is drawn into its own holder, which moves with its key the way an editor
  // does; a holder whose region is gone is dropped, and its picker leaves the bus.
  #syncPickers() {
    const regions = new Map([...this.renderRoot.querySelectorAll(".pick[data-key]")].map((r) => [r.dataset.key, r]));
    for (const key of this.#pickers.keys()) if (!regions.has(key)) this.#pickers.delete(key);
    for (const [key, region] of regions) {
      const spec = this.#wantedPickers.get(key);
      if (!spec) continue;
      let holder = this.#pickers.get(key);
      if (!holder) {
        holder = document.createElement("div");
        this.#pickers.set(key, holder);
      }
      render(
        spec.fixed
          ? html`<emotion-picker id=${spec.id} emotion=${spec.emotion} fixed before=${spec.before ?? nothing} intensity=${spec.intensity ?? nothing}></emotion-picker>`
          : html`<emotion-picker id=${spec.id} emotion=${spec.emotion} intensity=${spec.intensity ?? nothing}></emotion-picker>`,
        holder,
      );
      if (holder.parentNode !== region) region.replaceChildren(holder);
    }
  }

  disconnectedCallback() {
    for (const box of this.#boxes.values()) box.view.destroy();
    this.#boxes.clear();
    this.#pickers.clear();
    super.disconnectedCallback();
  }

  #send(event, focus) {
    this.#focusNext = focus;
    this.#actor.send(event);
    this.requestUpdate();
  }

  #add() {
    this.#actor.send({ type: "_add" });
    this.#focusNext = `.box[data-key="${this.#actor.snapshot?.context.drafts.at(-1)?.id}:situation"]`;
    this.requestUpdate();
  }

  // An earlier day's boxes take no keyboard, so its sheet opens with it on Close.
  #open(id) {
    const writing = writable(this.#actor.snapshot.context);
    this.#send({ type: "_open", id }, writing ? `.box[data-key="${id}:situation"]` : `.sheet[data-id="${id}"] .close`);
  }

  #done(id) {
    this.#send({ type: "_done", id }, `.card[data-id="${id}"]`);
  }

  // After a key the keyboard moves on to the row after the sheet; with none it goes to + Add
  // sheet, as updated() sees it went. After a press nothing moves.
  #delete(id) {
    const rows = this.#rows();
    const next = rows[rows.findIndex((row) => row.dataset.id === id) + 1];
    this.#send({ type: "_delete", id }, next && !this.#byPress ? `[data-id="${next.dataset.id}"]` : null);
  }

  #tag(tag) {
    return tag ? html`<span class="tag ${tag === "Not sure" ? "unsure" : ""}">${tag}</span>` : nothing;
  }

  #card(context, r) {
    const { situation, thought, balanced, shift } = cardOf(context, r);
    return html`<button type="button" class="card" data-id=${r.id} @click=${() => this.#open(r.id)}>
      <span class="cap">Thought record</span>
      ${situation || thought
        ? html`<span class="item">${situation ? html`<span class="r">${situation}</span>` : nothing}${thought ? html`<span class="l">${thought}</span>` : nothing}</span>`
        : nothing}
      ${balanced ? html`<span class="item"><span class="r">Balanced</span><span class="l">${balanced}</span></span>` : nothing}
      ${shift
        ? html`<span class="shift"
            >${shift.word
              ? html`<span>${shift.word}${shift.before != null ? html` <b>${shift.before}%</b>` : nothing}${shift.after != null
                  ? html` → <b class=${shift.down ? "down" : ""}>${shift.after}%</b>`
                  : nothing}</span>`
              : nothing}${shift.word && shift.trap ? html`<span aria-hidden="true">·</span>` : nothing}${shift.trap
              ? html`${this.#tag(shift.trap.tag)}<span>${shift.trap.name}</span>`
              : nothing}</span
          >`
        : nothing}
    </button>`;
  }

  // One box as the render wants it; the editor inside it is made in updated(). A press on
  // the caption puts the keyboard in its box, as a label does for a field.
  #box(context, draft, field) {
    const { label, hint } = BOXES[field];
    const key = `${draft.id}:${field}`;
    this.#wanted.set(key, { id: draft.id, field, label, hint, read: !writable(context), text: draft[field] });
    const focus = () => {
      const box = this.#boxes.get(key);
      if (box) this.#focusBox(box);
    };
    return html`<div class="field ${field}">
      <span class="cap" aria-hidden="true" @click=${focus}>${label}</span>
      <div class="box" data-key=${key} data-field=${field}></div>
    </div>`;
  }

  // A picker as the render wants it; it is drawn into its region in updated().
  #picker(draft, which) {
    const key = `${draft.id}:${which}`;
    this.#wantedPickers.set(key, {
      id: pickerId(draft.id, which),
      fixed: which === "after",
      emotion: draft.emotion?.word ?? "",
      before: draft.before == null ? null : String(draft.before),
      intensity: (which === "after" ? draft.after : draft.before) == null ? null : String(which === "after" ? draft.after : draft.before),
    });
    return html`<div class="pick" data-key=${key}></div>`;
  }

  #trap(context, draft, read) {
    const field = trapField(context, draft);
    if (!field) return nothing;
    if (read) {
      const chosen = field.chips.find((c) => c.chosen);
      return chosen
        ? html`<div class="field"><span class="cap">Thinking trap</span><span class="said">${chosen.name}</span></div>`
        : nothing;
    }
    // The one chip Tab reaches: the one chosen, else the one suggested, else the first.
    const entry = field.chips.find((c) => c.chosen) ?? field.chips.find((c) => c.tag) ?? field.chips[0];
    return html`<div class="field">
      <span class="cap" id="trap-${draft.id}">Thinking trap</span>
      <div class="traps" role="group" aria-labelledby="trap-${draft.id}" @keydown=${this.#chipKey}>
        ${field.chips.map(
          (c) => html`<button
            type="button"
            class="chip ${c.chosen ? "picked" : ""} ${c.tag ? "sugg" : ""} ${c.tag === "Not sure" ? "unsure" : ""}"
            data-option=${c.id}
            aria-pressed=${String(c.chosen)}
            tabindex=${c === entry ? 0 : -1}
            @click=${() => this.#actor.send({ type: "_trap", id: draft.id, option: c.id })}
          >${c.name}${this.#tag(c.tag)}</button>`,
        )}
      </div>
      ${field.why
        ? html`<span class="why"><b>${field.why.name}:</b> ${field.why.description} Press it to keep it, or choose another.</span>`
        : nothing}
      ${field.hint ? html`<span class="hint">${field.hint}</span>` : nothing}
    </div>`;
  }

  #sheet(context, draft) {
    const read = !writable(context);
    const word = draft.emotion?.word;
    // Escape on a button, a chip or a picker's field folds the sheet like Done; the key is
    // taken so nothing around it acts too. The boxes decide their own Escape, for Vim
    // (#keys), and a picker's grid keeps its own.
    const keydown = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      this.#done(draft.id);
    };
    // The press keeps the keyboard in the box: leaving it would save the box finished.
    const stay = (e) => e.preventDefault();
    return html`<div class="sheet ${read ? "read" : ""}" data-id=${draft.id} role="group" aria-label="Thought record" @keydown=${keydown}>
      <div class="two">${this.#box(context, draft, "situation")} ${this.#box(context, draft, "thought")}</div>
      ${read
        ? word
          ? html`<div class="field"><span class="cap">Feeling</span><span class="said">${word} ${pct(draft.before)}</span></div>`
          : nothing
        : html`<div class="field"><span class="cap">Feeling</span>${this.#picker(draft, "before")}</div>`}
      ${this.#trap(context, draft, read)} ${this.#box(context, draft, "balanced")}
      ${word
        ? html`<div class="field">
            <span class="cap">${word} now</span>
            ${read ? html`<span class="said">${pct(draft.after)}</span>` : this.#picker(draft, "after")}
          </div>`
        : nothing}
      <div class="foot">
        <div class="buttons">
          ${read ? nothing : html`<button type="button" class="delete" @mousedown=${stay} @click=${() => this.#delete(draft.id)}>Delete</button>`}
          <button type="button" class=${read ? "close" : "done"} @click=${() => this.#done(draft.id)}>${read ? "Close" : "Done"}</button>
        </div>
      </div>
    </div>`;
  }

  // A new thought record joins the list where it will stand once kept, last, so the sheet
  // keeps its place (and the keyboard) when the fact first announces it.
  #items({ thoughtRecords, drafts }) {
    return [...thoughtRecords, ...drafts.filter((d) => !thoughtRecords.some((r) => r.id === d.id))];
  }

  render() {
    const snapshot = this.#actor.snapshot;
    if (!snapshot) return nothing;
    const failed = snapshot.matches("failed");
    const { context } = snapshot;
    const { drafts } = context;
    this.#wanted.clear();
    this.#wantedPickers.clear();
    const items = this.#items(context);
    const draftOf = (r) => drafts.find((d) => d.id === r.id);
    if (!items.length && !failed) return nothing;
    return html`<section tabindex="-1" aria-label="Thought records">
      ${failed ? html`<p class="empty">Thought records are unavailable.</p>` : nothing}
      ${items.length
        ? html`<div class="list" @keydown=${this.#rowKey}>
            ${items.map((r) => (draftOf(r) ? this.#sheet(context, draftOf(r)) : this.#card(context, r)))}
          </div>`
        : nothing}
    </section>`;
  }
}

customElements.define("thought-record-cards", ThoughtRecordCards);
