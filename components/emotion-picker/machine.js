import { setup, assign, emit, fromPromise } from "xstate";

// A view component (3.1) that keeps no data: the view that draws it gives it an id and the
// starting value as attributes and saves what it announces (8). Its actor holds only UI state:
// the word and strength shown, what is typed in the field, whether the list and the grid are
// open, and the Vim keys preference that `settings` owns (12), asked once for the starting
// picture and followed through settings.changed (4.3). The ask arrives through `input`, so the
// machine imports in Node.

// The words, by row (energy, high to low) and column (unpleasant to pleasant). A word's row
// and column are its place, so the grid is the only source of its energy and pleasantness.
export const GRID = [
  ["Enraged", "Panicked", "Stressed", "Surprised", "Excited", "Ecstatic"],
  ["Furious", "Anxious", "Nervous", "Energized", "Motivated", "Thrilled"],
  ["Angry", "Worried", "Irritated", "Curious", "Hopeful", "Proud"],
  ["Ashamed", "Guilty", "Disappointed", "Calm", "Grateful", "Content"],
  ["Hurt", "Sad", "Lonely", "Relaxed", "At ease", "Loved"],
  ["Hopeless", "Depressed", "Exhausted", "Sleepy", "Peaceful", "Serene"],
];
export const SIZE = GRID.length;
export const WORDS = GRID.flatMap((row, r) => row.map((word, c) => ({ word, r, c })));

export const find = (word) => {
  const key = String(word ?? "").trim().toLowerCase();
  return key ? WORDS.find((x) => x.word.toLowerCase() === key) ?? null : null;
};
export const energyOf = (x) => +((2.5 - x.r) / 2.5).toFixed(1);
export const pleasantnessOf = (x) => +((x.c - 2.5) / 2.5).toFixed(1);
export const halfOf = (x) => (x.c < SIZE / 2 ? "unpleasant" : "pleasant");
// What each quarter of the grid means, shown beside a suggestion and under the field.
export const quarterOf = (x) =>
  `${x.r < SIZE / 2 ? "High" : "Low"} energy, ${halfOf(x) === "unpleasant" ? "unpleasant" : "pleasant"}`;

export const MAX_SUGGESTIONS = 6;

// The rows the field lists for what is typed: the words that start with it, then the words
// that contain it, at most six, each with where the typed part sits in it; then a row to keep
// the typed word as the user's own when it is not one of the words.
export function suggestions(typed) {
  const text = String(typed ?? "").trim();
  const q = text.toLowerCase();
  if (!q) return [];
  const starts = WORDS.filter((x) => x.word.toLowerCase().startsWith(q));
  const contains = WORDS.filter((x) => !x.word.toLowerCase().startsWith(q) && x.word.toLowerCase().includes(q));
  const rows = [...starts, ...contains].slice(0, MAX_SUGGESTIONS).map((x) => ({
    word: x.word,
    own: false,
    at: x.word.toLowerCase().indexOf(q),
    length: q.length,
    what: quarterOf(x),
  }));
  if (!find(text)) rows.push({ word: text, own: true, at: -1, length: 0, what: "your own word" });
  return rows;
}

// A strength from an attribute or the slider: 0 to 100 in steps of 5, or null when unset.
export function strengthOf(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.round(n / 5) * 5));
}

// The line under the field, as its parts: the word and where it sits.
export function whereOf(emotion) {
  if (!emotion) return null;
  const x = find(emotion);
  return { word: emotion, what: x ? quarterOf(x).toLowerCase() : "your own word, not in the grid" };
}

// Whether a grid word is lit as close to the picked one: its neighbours, diagonals included.
export const near = (x, picked) => !!picked && x !== picked && Math.abs(x.r - picked.r) <= 1 && Math.abs(x.c - picked.c) <= 1;

// The move a key makes in the grid, as [rows, columns], or null when the key is not the
// grid's: the arrows always, and h, j, k and l with Vim keys on (12).
export function gridMove(key, vimKeys) {
  const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  const vim = { k: [-1, 0], j: [1, 0], h: [0, -1], l: [0, 1] };
  return arrows[key] ?? (vimKeys ? vim[key] : undefined) ?? null;
}

// The word one move away, or null at the grid's edge.
export function stepFrom(x, [dr, dc]) {
  const r = x.r + dr;
  const c = x.c + dc;
  if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return null;
  return WORDS[r * SIZE + c];
}

// What emotion.picked carries: the feeling and its strength as the picker shows them.
export function payloadOf(context) {
  const x = find(context.emotion);
  return {
    for: context.instance || "emotion-picker",
    emotion: context.emotion,
    energy: x ? energyOf(x) : null,
    pleasantness: x ? pleasantnessOf(x) : null,
    intensity: context.intensity,
    mapped: !!x,
  };
}

// The strength the slider shows: the one being dragged, else the one set.
export const shownStrength = (context) => context.sliding ?? context.intensity;

const announce = emit(({ context }) => ({ type: "emotion.picked", ...payloadOf(context) }));

// A pick from the list or the grid, or a cleared word. A word that is one of the grid's is
// kept in the grid's spelling. The slider starts at 50 when nothing set it yet, so a picked
// feeling always has a strength.
function picked(context, word) {
  const text = String(word ?? "").trim();
  const x = find(text);
  const emotion = x ? x.word : text;
  return {
    emotion,
    typed: emotion,
    listing: false,
    selected: 0,
    half: x ? halfOf(x) : context.half,
    intensity: context.intensity ?? (emotion ? 50 : null),
  };
}
const pick = assign(({ context, event }) => picked(context, event.word));

const listed = (context) => (context.listing ? suggestions(context.typed) : []);

export const machine = setup({
  actors: {
    settings: fromPromise(({ input }) => input.ask("settings", "read", {})),
  },
}).createMachine({
  id: "emotion-picker",
  meta: {
    description:
      "Lets the user name a feeling and how strong it is, wherever a sheet asks for one; drawn " +
      "by the view that holds it, which gives it an id and saves what it announces. It shows a " +
      "word field, a How strong slider from 0 to 100 in steps of 5, and Show all feelings. " +
      "Typing in the field lists up to six of its 36 words, those that start with what was typed " +
      "first, then those that contain it, and Use \"<word>\" to keep a word of the user's own; " +
      "↓ and ↑, or Ctrl+N and Ctrl+P, choose, and Enter or Tab takes it. Show all feelings opens " +
      "a grid of the 36 words on two axes, more energy higher up and more pleasant further " +
      "right, with the picked word in solid accent; a word's row and column give its energy and " +
      "pleasantness. The arrow keys, and h, j, k and l with Vim keys on, move by one word, Enter " +
      "picks it, and Escape closes the grid and returns to the field; Hide feelings closes it " +
      "too. On a phone, or in a card too narrow for six whole words across, the grid shows one " +
      "half at a time, behind Unpleasant | Pleasant; a word never breaks inside itself. With " +
      "fixed, only the slider shows, for rating the same feeling again, and before marks the " +
      "earlier rating on it. It announces emotion.picked, named by its own id, when a word is " +
      "picked and when the slider is let go. A word of the user's own has no place on the grid.",
    kind: "view",
    emits: ["emotion.picked"],
    asks: ["settings: read"],
    sends: [],
    attributes: ["emotion", "intensity", "fixed", "before"],
  },
  context: ({ input }) => {
    const emotion = String(input.emotion ?? "").trim();
    const x = find(emotion);
    return {
      ask: input.ask,
      instance: input.instance ?? null,
      emotion: x ? x.word : emotion,
      intensity: strengthOf(input.intensity),
      fixed: input.fixed === true,
      before: strengthOf(input.before),
      vimKeys: false,
      typed: x ? x.word : emotion,
      listing: false,
      selected: 0,
      open: false,
      half: x ? halfOf(x) : "unpleasant",
      sliding: null,
    };
  },
  // A settings.changed that races the read is held until the reply lands (4.2).
  invoke: {
    src: "settings",
    input: ({ context }) => ({ ask: context.ask }),
    onDone: { actions: assign({ vimKeys: ({ event }) => event.output?.vimKeys === true }) },
    onError: {},
  },
  on: {
    "settings.changed": { actions: assign({ vimKeys: ({ event }) => event.vimKeys === true }) },
    // The holding view changed an attribute: the new starting value replaces what is shown,
    // except a word being typed, which stays until it is taken or dropped.
    _attributes: {
      actions: assign(({ context, event }) => {
        const emotion = String(event.emotion ?? "").trim();
        const x = find(emotion);
        const word = x ? x.word : emotion;
        return {
          emotion: word,
          typed: context.listing ? context.typed : word,
          intensity: strengthOf(event.intensity),
          fixed: event.fixed === true,
          before: strengthOf(event.before),
          half: x ? halfOf(x) : context.half,
        };
      }),
    },
    _type: {
      actions: assign(({ event }) => ({ typed: String(event.text ?? ""), listing: String(event.text ?? "").trim() !== "", selected: 0 })),
    },
    // Coming back to a field that holds a word not taken yet lists it again.
    _focus: {
      actions: assign(({ context }) => ({ listing: context.typed.trim() !== "" && context.typed !== context.emotion, selected: 0 })),
    },
    _blur: { actions: assign({ listing: false }) },
    _move: {
      guard: ({ context }) => listed(context).length > 0,
      actions: assign(({ context, event }) => {
        const n = listed(context).length;
        return { selected: (context.selected + (event.by > 0 ? 1 : -1) + n) % n };
      }),
    },
    // Enter or Tab takes the chosen row; Enter in an emptied field clears the word, which is
    // announced like a pick, so the holding view can save and undo it.
    _take: [
      {
        guard: ({ context }) => !context.fixed && listed(context).length > 0,
        actions: [assign(({ context }) => picked(context, listed(context)[context.selected].word)), announce],
      },
      {
        guard: ({ context, event }) => !context.fixed && event.key === "Enter" && context.typed.trim() === "" && context.emotion !== "",
        actions: [assign(({ context }) => picked(context, "")), announce],
      },
    ],
    // Escape in the field: the list closes and the field shows the picked word again.
    _drop: { actions: assign(({ context }) => ({ listing: false, typed: context.emotion, selected: 0 })) },
    _pick: { guard: ({ context }) => !context.fixed, actions: [pick, announce] },
    _map: { actions: assign(({ context }) => ({ open: !context.open })) },
    _shut: { actions: assign({ open: false }) },
    _half: { guard: ({ event }) => event.half === "unpleasant" || event.half === "pleasant", actions: assign({ half: ({ event }) => event.half }) },
    _slide: { actions: assign({ sliding: ({ event }) => strengthOf(event.value) }) },
    // The slider let go. With no word picked there is nothing to announce yet: the strength
    // rides the pick that follows.
    _rate: [
      { guard: ({ context }) => context.emotion !== "", actions: [assign({ intensity: ({ event }) => strengthOf(event.value), sliding: null }), announce] },
      { actions: assign({ intensity: ({ event }) => strengthOf(event.value), sliding: null }) },
    ],
  },
});
