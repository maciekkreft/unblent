import { LitElement, html, css, nothing } from "lit";
import { mount, unmount, ask } from "bus";
import { pickerKey } from "editor";
import { machine, GRID, WORDS, SIZE, find, near, gridMove, stepFrom, halfOf, suggestions, whereOf, shownStrength } from "./machine.js";
import picked from "./events/emotion.picked.json" with { type: "json" };

// The view a sheet draws for a feeling (8): the holding view gives the id and the starting
// value as attributes, and saves what emotion.picked announces. The look follows the design
// the owner approved: the field and its list are the editor kit's picker lists (10), the
// grid is a set of buttons moved through with the arrow keys, like matrix-sheet's places,
// and the slider is a native range input, so a drag, a click, the arrow keys and VoiceOver
// all work without code of our own.

// Section 10: a reactive controller is the home for attaching an actor to a view.
class ActorController {
  constructor(host) {
    this.host = host;
    host.addController(this);
  }

  hostConnected() {
    const instance = this.host.id || undefined;
    this.actor = mount(machine, {
      instance,
      input: {
        ask: (target, name, payload) => ask(machine, target, name, payload, instance),
        instance: instance ?? null,
        ...this.host.startingValue(),
      },
      events: { "emotion.picked": picked },
    });
    this.subscription = this.actor.subscribe(() => this.host.requestUpdate());
  }

  hostDisconnected() {
    this.subscription?.unsubscribe();
    unmount(this.actor);
    this.actor = null;
  }

  get snapshot() {
    return this.actor?.getSnapshot();
  }

  send(event) {
    this.actor?.send(event);
  }
}

// The picker's own width under which the grid shows one half at a time, as the design's phone
// layout: six columns of whole words need about this much, and a word never breaks inside
// itself. 40rem is a literal, not a token, because 7.4 tokens hold no breakpoints.
const NARROW_REM = 40;

class EmotionPicker extends LitElement {
  static properties = {
    emotion: { type: String },
    intensity: { type: String },
    fixed: { type: Boolean },
    before: { type: String },
  };

  static styles = css`
    :host {
      display: block;
      container-type: inline-size;
      color: var(--color-body);
      min-width: 0;
      --thumb: calc(var(--space-md) + var(--space-xs));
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
    button:focus-visible,
    input:focus-visible {
      outline: none;
      box-shadow: var(--focus-ring);
    }
    .cap {
      font-size: var(--text-caption);
      font-weight: var(--weight-semibold);
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--color-body-mid);
    }
    .ep {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);
      min-width: 0;
    }
    .top {
      display: flex;
      gap: var(--space-sm);
      align-items: flex-start;
    }
    .ac {
      position: relative;
      flex: 1;
      min-width: 0;
    }
    input.line {
      font: inherit;
      color: var(--color-ink);
      width: 100%;
      box-sizing: border-box;
      padding: var(--space-sm);
      background: var(--color-canvas);
      border: var(--border-width) solid var(--color-border);
      border-radius: var(--radius-sm);
      min-height: calc(var(--text-body) * var(--leading-normal) + var(--space-md));
    }
    input.line::placeholder {
      color: var(--color-mute);
    }
    .mapbtn {
      padding: var(--space-sm) var(--space-md);
      border-radius: var(--radius-md);
      white-space: nowrap;
    }
    .mapbtn:hover {
      background: var(--color-surface-hover);
    }
    .mapbtn[aria-expanded="true"] {
      background: var(--color-surface-active);
    }
    .where {
      font-size: var(--text-caption);
      color: var(--color-body-mid);
      min-height: calc(var(--text-caption) * var(--leading-normal));
    }
    .where b {
      color: var(--color-accent-active);
      font-weight: var(--weight-semibold);
    }

    /* The suggestion list: the editor kit's picker look (the # and [[ lists). */
    .list {
      position: absolute;
      z-index: 2;
      left: 0;
      right: 0;
      top: calc(100% + var(--space-xs));
      display: flex;
      flex-direction: column;
      gap: var(--space-2xs);
      padding: var(--space-xs);
      background: var(--color-canvas);
      border: var(--border-width) solid var(--color-border-strong);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-card);
      line-height: var(--leading-tight);
    }
    .row {
      display: grid;
      grid-template-columns: minmax(min-content, 1fr) auto;
      gap: var(--space-md);
      align-items: baseline;
      text-align: left;
      padding: var(--space-xs) var(--space-sm);
      border-color: transparent;
      border-radius: var(--radius-sm);
      background: transparent;
    }
    .row.cur,
    .row:hover {
      background: var(--color-surface-hover);
    }
    .row .nm {
      font-size: var(--text-body);
    }
    .row .cat {
      text-align: right;
    }
    .row mark {
      background: none;
      color: var(--color-accent-active);
      font-weight: var(--weight-semibold);
    }
    .cat {
      font-size: var(--text-caption);
      color: var(--color-body-mid);
    }

    /* The grid of words. */
    .map {
      display: flex;
      flex-direction: column;
      gap: var(--space-sm);
      padding: var(--space-sm);
      border: var(--border-width) solid var(--color-border);
      border-radius: var(--radius-sm);
      background: var(--color-canvas);
    }
    .axis {
      font-size: var(--text-caption);
      color: var(--color-body-mid);
      display: flex;
      justify-content: space-between;
      gap: var(--space-sm);
    }
    .seg {
      display: inline-flex;
      align-self: flex-start;
      border: var(--border-width) solid var(--color-border-strong);
      border-radius: var(--radius-md);
      overflow: hidden;
      background: var(--color-canvas);
    }
    .seg button {
      border: 0;
      border-radius: 0;
      padding: var(--space-xs) var(--space-md);
      background: transparent;
      color: var(--color-body);
    }
    .seg button[aria-pressed="true"] {
      background: var(--color-accent);
      color: var(--color-accent-text);
    }
    .egwrap {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: var(--space-xs);
    }
    .vaxis {
      writing-mode: vertical-rl;
      transform: rotate(180deg);
      text-align: center;
      font-size: var(--text-caption);
      color: var(--color-body-mid);
      display: flex;
      justify-content: space-between;
    }
    .eg {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr)) var(--space-xs) repeat(3, minmax(0, 1fr));
      gap: var(--space-2xs);
      min-width: 0;
    }
    .eg .hsplit {
      grid-column: 1 / -1;
      height: var(--space-xs);
    }
    .w {
      padding: var(--space-xs) var(--space-2xs);
      border-radius: var(--radius-sm);
      border-color: transparent;
      font-size: var(--text-sm);
      color: var(--color-ink);
      background: var(--color-canvas-soft);
      min-width: 0;
      line-height: var(--leading-tight);
      min-height: calc(var(--space-xl) - var(--space-xs));
    }
    .w.hi {
      background: var(--color-surface-active);
    }
    .w:hover {
      border-color: var(--color-border-strong);
    }
    .w.picked {
      background: var(--color-accent);
      color: var(--color-accent-text);
    }
    /* All 36 words show at once where the picker is wide enough; in a narrow card or on a
       phone the grid shows one half at a time, and its words are smaller where even three
       whole words would not fit. */
    :host(:not([narrow])) .seg {
      display: none;
    }
    :host([narrow]) .eg {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    :host([narrow]) .eg .split {
      display: none;
    }
    :host([narrow]) .eg[data-half="pleasant"] .u,
    :host([narrow]) .eg[data-half="unpleasant"] .p {
      display: none;
    }
    :host([narrow]) .eg .w {
      min-height: var(--space-xl);
      font-size: var(--text-sm);
    }
    @container (width < 22rem) {
      :host([narrow]) .eg .w {
        font-size: var(--text-caption);
      }
    }

    /* The strength slider. The fill is drawn from --v. */
    .rate {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: var(--space-xs) var(--space-md);
      align-items: center;
    }
    .rate .cap {
      grid-column: 1 / -1;
    }
    .slide {
      position: relative;
      min-width: 0;
    }
    input[type="range"] {
      -webkit-appearance: none;
      appearance: none;
      display: block;
      width: 100%;
      margin: 0;
      height: var(--space-lg);
      background: transparent;
      cursor: pointer;
    }
    input[type="range"]:focus-visible {
      box-shadow: none;
    }
    input[type="range"]::-webkit-slider-runnable-track {
      height: var(--space-sm);
      border-radius: var(--radius-full);
      background: linear-gradient(to right, var(--color-accent) var(--v), var(--color-surface-active) var(--v));
    }
    input[type="range"]::-moz-range-track {
      height: var(--space-sm);
      border-radius: var(--radius-full);
      background: var(--color-surface-active);
    }
    input[type="range"]::-moz-range-progress {
      height: var(--space-sm);
      border-radius: var(--radius-full);
      background: var(--color-accent);
    }
    input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      width: var(--thumb);
      height: var(--thumb);
      margin-top: calc((var(--space-sm) - var(--thumb)) / 2);
      border-radius: var(--radius-full);
      background: var(--color-canvas);
      border: var(--space-2xs) solid var(--color-accent);
      box-shadow: var(--shadow-card);
    }
    input[type="range"]::-moz-range-thumb {
      width: var(--space-md);
      height: var(--space-md);
      border-radius: var(--radius-full);
      background: var(--color-canvas);
      border: var(--space-2xs) solid var(--color-accent);
    }
    input[type="range"]:focus-visible::-webkit-slider-thumb {
      box-shadow: var(--focus-ring);
    }
    input[type="range"]:focus-visible::-moz-range-thumb {
      box-shadow: var(--focus-ring);
    }
    .unset input[type="range"]::-webkit-slider-thumb {
      border-color: var(--color-border-strong);
    }
    .unset input[type="range"]::-moz-range-thumb {
      border-color: var(--color-border-strong);
    }
    /* Where the feeling stood before, on the re-rating slider, centred on the track. */
    .was {
      position: absolute;
      top: calc(var(--space-lg) / 2 - var(--space-sm));
      height: var(--space-md);
      width: calc(var(--space-2xs) + var(--border-width));
      border-radius: var(--border-width);
      background: var(--color-ink);
      left: calc(var(--b) * (100% - var(--thumb)) / 100 + var(--thumb) / 2 - var(--border-width));
      pointer-events: none;
    }
    .ticks {
      display: flex;
      justify-content: space-between;
      font-size: var(--text-caption);
      color: var(--color-body-mid);
      font-variant-numeric: tabular-nums;
      padding: 0 var(--space-2xs);
    }
    .pct {
      font-size: var(--text-sm);
      color: var(--color-ink);
      font-variant-numeric: tabular-nums;
      min-width: calc(var(--text-sm) * 3.2);
      text-align: right;
    }
    .pct.none {
      color: var(--color-mute);
    }
  `;

  #actor = new ActorController(this);

  constructor() {
    super();
    this.emotion = "";
    this.intensity = null;
    this.fixed = false;
    this.before = null;
  }

  // The starting value, as the attributes give it.
  startingValue() {
    return { emotion: this.emotion ?? "", intensity: this.intensity, fixed: this.fixed === true, before: this.before };
  }

  // The half grid follows the picker's own width, so a phone, the phone preview and a narrow
  // card on the desk all get it.
  #size = new ResizeObserver(([entry]) => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    this.toggleAttribute("narrow", entry.contentRect.width < NARROW_REM * rem);
  });

  connectedCallback() {
    super.connectedCallback();
    this.#size.observe(this);
  }

  disconnectedCallback() {
    this.#size.disconnect();
    super.disconnectedCallback();
  }

  willUpdate(changed) {
    // The first update draws the value the actor started with; later ones follow the holder.
    if (!this.hasUpdated || !this.#actor.snapshot) return;
    if (["emotion", "intensity", "fixed", "before"].some((k) => changed.has(k)))
      this.#actor.send({ type: "_attributes", ...this.startingValue() });
  }

  get #context() {
    return this.#actor.snapshot?.context;
  }

  // Keys in the field: the kit's picker keys while the list is open (10); Escape without a
  // list, and every other key, is left to the view that holds the picker.
  #fieldKey(event) {
    const context = this.#context;
    const move = pickerKey(event);
    if (!move) return;
    if (move === "close") {
      if (!context.listing && context.typed === context.emotion) return;
      event.preventDefault();
      event.stopPropagation();
      this.#actor.send({ type: "_drop" });
      return;
    }
    const rows = context.listing ? suggestions(context.typed) : [];
    if (move === "pick" && event.key === "Enter" && !rows.length && context.typed.trim() === "" && context.emotion !== "") {
      event.preventDefault();
      event.stopPropagation();
      this.#actor.send({ type: "_take", key: "Enter" });
      return;
    }
    if (!rows.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (move === "pick") this.#actor.send({ type: "_take", key: event.key });
    else this.#actor.send({ type: "_move", by: move === "down" ? 1 : -1 });
  }

  // Keys in the grid: a move by one word, and Escape back to the field. In the half grid a move
  // past the shown half turns to the other half.
  async #gridKey(event) {
    const context = this.#context;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.#actor.send({ type: "_shut" });
      await this.updateComplete;
      this.renderRoot.querySelector("input.line")?.focus();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const move = gridMove(event.key, context.vimKeys);
    const from = event.target.closest?.(".w");
    if (!move || !from) return;
    event.preventDefault();
    event.stopPropagation();
    const next = stepFrom(WORDS[+from.dataset.r * SIZE + +from.dataset.c], move);
    if (!next) return;
    if (this.hasAttribute("narrow") && halfOf(next) !== context.half) {
      this.#actor.send({ type: "_half", half: halfOf(next) });
      await this.updateComplete;
    }
    this.renderRoot.querySelector(`.w[data-r="${next.r}"][data-c="${next.c}"]`)?.focus();
  }

  async #pickWord(word) {
    this.#actor.send({ type: "_pick", word });
    await this.updateComplete;
    this.renderRoot.querySelector(".w.picked")?.focus();
  }

  #row(row, i, selected) {
    const name = row.own
      ? html`Use “${row.word}”`
      : html`${row.word.slice(0, row.at)}<mark>${row.word.slice(row.at, row.at + row.length)}</mark>${row.word.slice(row.at + row.length)}`;
    return html`<button
      type="button"
      class="row ${i === selected ? "cur" : ""}"
      id="row-${i}"
      role="option"
      tabindex="-1"
      aria-selected=${String(i === selected)}
      @mousedown=${(e) => {
        e.preventDefault();
        this.#actor.send({ type: "_pick", word: row.word });
      }}
    ><span class="nm">${name}</span><span class="cat">${row.what}</span></button>`;
  }

  #grid(context) {
    const sel = find(context.emotion);
    // The one word Tab reaches: the picked word where it shows, else the first shown word.
    const narrow = this.hasAttribute("narrow");
    const first = narrow && context.half === "pleasant" ? WORDS[SIZE / 2] : WORDS[0];
    const entry = sel && (!narrow || halfOf(sel) === context.half) ? sel : first;
    const cells = [];
    GRID.forEach((row, r) => {
      if (r === SIZE / 2) cells.push(html`<span class="hsplit"></span>`);
      row.forEach((word, c) => {
        if (c === SIZE / 2) cells.push(html`<span class="split"></span>`);
        const x = WORDS[r * SIZE + c];
        cells.push(html`<button
          type="button"
          class="w ${c < SIZE / 2 ? "u" : "p"} ${x === sel ? "picked" : near(x, sel) ? "hi" : ""}"
          data-r=${r}
          data-c=${c}
          aria-pressed=${String(x === sel)}
          tabindex=${x === entry ? 0 : -1}
          @click=${() => this.#pickWord(word)}
        >${word}</button>`);
      });
    });
    return html`<div class="map" @keydown=${(e) => this.#gridKey(e)}>
      <span class="seg" role="group" aria-label="Half of the grid">
        ${["unpleasant", "pleasant"].map(
          (half) => html`<button type="button" aria-pressed=${String(context.half === half)} @click=${() => this.#actor.send({ type: "_half", half })}>
            ${half === "unpleasant" ? "Unpleasant" : "Pleasant"}
          </button>`,
        )}
      </span>
      <div class="egwrap">
        <div class="vaxis"><span>Low energy</span><span>High energy</span></div>
        <div class="eg" lang="en" data-half=${context.half}>${cells}</div>
      </div>
      <div class="axis"><span>← Unpleasant</span><span>Pleasant →</span></div>
    </div>`;
  }

  #slider(context, label) {
    const value = shownStrength(context);
    const set = value != null;
    const before = context.before;
    return html`<div class="rate ${set ? "" : "unset"}">
      <span class="cap">${label}</span>
      <div class="slide" style="--b: ${before ?? 0}">
        <input
          type="range"
          min="0"
          max="100"
          step="5"
          .value=${String(set ? value : 50)}
          aria-label=${label}
          style="--v: ${set ? value : 0}%"
          @input=${(e) => this.#actor.send({ type: "_slide", value: e.target.value })}
          @change=${(e) => this.#actor.send({ type: "_rate", value: e.target.value })}
        />
        ${before != null ? html`<span class="was" title="Before ${before}%"></span>` : nothing}
        <div class="ticks"><span>0</span><span>50</span><span>100%</span></div>
      </div>
      <span class="pct ${set ? "" : "none"}">${set ? `${value}%` : "–"}</span>
    </div>`;
  }

  render() {
    const context = this.#context;
    if (!context) return nothing;
    if (context.fixed) return this.#slider(context, "How strong now");
    const rows = context.listing ? suggestions(context.typed) : [];
    const where = whereOf(context.emotion);
    return html`<div class="ep">
      <div class="top">
        <div class="ac">
          <input
            class="line"
            placeholder="Type a feeling…"
            autocomplete="off"
            aria-label="Feeling"
            role="combobox"
            aria-autocomplete="list"
            aria-controls="list"
            aria-expanded=${String(rows.length > 0)}
            aria-activedescendant=${rows.length ? `row-${context.selected}` : ""}
            .value=${context.typed}
            @input=${(e) => this.#actor.send({ type: "_type", text: e.target.value })}
            @focus=${() => this.#actor.send({ type: "_focus" })}
            @blur=${() => this.#actor.send({ type: "_blur" })}
            @keydown=${(e) => this.#fieldKey(e)}
          />
          ${rows.length
            ? html`<div class="list" id="list" role="listbox" aria-label="Feelings">${rows.map((row, i) => this.#row(row, i, context.selected))}</div>`
            : nothing}
        </div>
        <button type="button" class="mapbtn" aria-expanded=${String(context.open)} @click=${() => this.#actor.send({ type: "_map" })}>
          ${context.open ? "Hide feelings" : "Show all feelings"}
        </button>
      </div>
      <span class="where">${where ? html`<b>${where.word}</b> · ${where.what}` : nothing}</span>
      ${context.open ? this.#grid(context) : nothing}
      ${this.#slider(context, "How strong")}
    </div>`;
  }
}

customElements.define("emotion-picker", EmotionPicker);
