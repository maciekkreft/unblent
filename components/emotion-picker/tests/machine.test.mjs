import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createActor } from "xstate";
import { Validator } from "@cfworker/json-schema";
import { machine, GRID, WORDS, find, energyOf, pleasantnessOf, quarterOf, suggestions, strengthOf, whereOf, near, gridMove, stepFrom, payloadOf } from "../machine.js";

// emotion-picker's decisions, against the machine alone: the words and their places, what the
// field lists for what is typed, what a pick and the slider announce, and where the grid's
// keys go.

const SCHEMA = new Validator(JSON.parse(readFileSync(new URL("../events/emotion.picked.json", import.meta.url), "utf8")), "2020-12");

const flush = () => new Promise((r) => setTimeout(r, 0));

async function start(input = {}, { vimKeys } = {}) {
  const actor = createActor(machine, {
    input: {
      ask: () => Promise.resolve(vimKeys == null ? { error: "no-answerer" } : { vimKeys }),
      instance: "feeling",
      ...input,
    },
  });
  const emitted = [];
  actor.on("emotion.picked", (e) => {
    const { type, ...payload } = e;
    assert.ok(SCHEMA.validate(payload).valid, JSON.stringify(payload));
    emitted.push(payload);
  });
  actor.start();
  await flush();
  return { actor, emitted, ctx: () => actor.getSnapshot().context };
}

test("the grid holds 36 words, nine in each quarter, and a word's row and column give its place", () => {
  assert.equal(WORDS.length, 36);
  assert.equal(new Set(WORDS.map((x) => x.word)).size, 36);
  const quarters = WORDS.reduce((n, x) => ({ ...n, [quarterOf(x)]: (n[quarterOf(x)] ?? 0) + 1 }), {});
  assert.deepEqual(quarters, { "High energy, unpleasant": 9, "High energy, pleasant": 9, "Low energy, unpleasant": 9, "Low energy, pleasant": 9 });
  const at = (w) => [energyOf(find(w)), pleasantnessOf(find(w))];
  assert.deepEqual(at("Enraged"), [1, -1]);
  assert.deepEqual(at("Anxious"), [0.6, -0.6]);
  assert.deepEqual(at("Calm"), [-0.2, 0.2]);
  assert.deepEqual(at("Serene"), [-1, 1]);
  assert.equal(GRID[1][1], "Anxious");
  assert.equal(find(" at EASE ").word, "At ease", "a word is found whatever its case");
  assert.equal(find("Glum"), null);
});

test("the field lists the words that start with what was typed, then those that contain it, at most six, then the user's own word", () => {
  assert.deepEqual(suggestions(""), []);
  assert.deepEqual(suggestions("   "), []);
  const an = suggestions("an");
  assert.deepEqual(an.map((r) => r.word), ["Anxious", "Angry", "Panicked", "an"]);
  assert.deepEqual(an.map((r) => r.own), [false, false, false, true]);
  assert.deepEqual([an[2].at, an[2].length], [1, 2], "the typed part is marked where it sits");
  assert.equal(an[0].what, "High energy, unpleasant");
  assert.equal(an[3].what, "your own word");
  const e = suggestions("e");
  assert.equal(e.filter((r) => !r.own).length, 6, "at most six words");
  assert.ok(e.slice(0, 4).every((r) => r.word.toLowerCase().startsWith("e")), "the words that start with it come first");
  assert.deepEqual(suggestions("Anxious").map((r) => r.word), ["Anxious"], "a word of the grid needs no own-word row");
  assert.deepEqual(suggestions("anxious").map((r) => r.own), [false]);
  assert.deepEqual(suggestions(" Glum ").map((r) => [r.word, r.own]), [["Glum", true]]);
});

test("a strength is 0 to 100 in steps of 5, or unset", () => {
  assert.equal(strengthOf(null), null);
  assert.equal(strengthOf(""), null);
  assert.equal(strengthOf("abc"), null);
  assert.equal(strengthOf("80"), 80);
  assert.equal(strengthOf(83), 85);
  assert.equal(strengthOf(140), 100);
  assert.equal(strengthOf(-3), 0);
});

test("the line under the field says where the word sits, or that it is the user's own", () => {
  assert.equal(whereOf(""), null);
  assert.deepEqual(whereOf("Anxious"), { word: "Anxious", what: "high energy, unpleasant" });
  assert.deepEqual(whereOf("Glum"), { word: "Glum", what: "your own word, not in the grid" });
});

test("the grid lights the picked word's neighbours, and its keys move one word and stop at the edge", () => {
  const anxious = find("Anxious");
  assert.deepEqual(WORDS.filter((x) => near(x, anxious)).map((x) => x.word).sort(), ["Angry", "Enraged", "Furious", "Irritated", "Nervous", "Panicked", "Stressed", "Worried"]);
  assert.equal(WORDS.filter((x) => near(x, null)).length, 0);
  assert.deepEqual(gridMove("ArrowRight", false), [0, 1]);
  assert.deepEqual(gridMove("ArrowUp", false), [-1, 0]);
  assert.equal(gridMove("l", false), null, "h, j, k and l only with Vim keys on");
  assert.deepEqual(gridMove("l", true), [0, 1]);
  assert.deepEqual(gridMove("j", true), [1, 0]);
  assert.deepEqual(gridMove("k", true), [-1, 0]);
  assert.deepEqual(gridMove("h", true), [0, -1]);
  assert.equal(gridMove("x", true), null);
  assert.equal(stepFrom(anxious, [0, 1]).word, "Nervous");
  assert.equal(stepFrom(stepFrom(anxious, [0, 1]), [0, -1]).word, "Anxious", "a move and its way back return");
  assert.equal(stepFrom(find("Enraged"), [-1, 0]), null);
  assert.equal(stepFrom(find("Serene"), [0, 1]), null);
  assert.equal(stepFrom(find("Stressed"), [0, 1]).word, "Surprised", "a move crosses the gap between the halves");
});

test("taking a suggestion announces the word with its place and a strength of 50, named by the picker's id", async () => {
  const { actor, emitted, ctx } = await start();
  actor.send({ type: "_type", text: "an" });
  assert.equal(ctx().listing, true);
  actor.send({ type: "_move", by: 1 });
  actor.send({ type: "_move", by: 1 });
  actor.send({ type: "_move", by: -1 });
  assert.equal(ctx().selected, 1);
  actor.send({ type: "_move", by: -1 });
  actor.send({ type: "_move", by: -1 });
  assert.equal(ctx().selected, 3, "the choice wraps from the first row to the last");
  actor.send({ type: "_move", by: 1 });
  actor.send({ type: "_take", key: "Enter" });
  assert.deepEqual(emitted, [{ for: "feeling", emotion: "Anxious", energy: 0.6, pleasantness: -0.6, intensity: 50, mapped: true }]);
  assert.equal(ctx().typed, "Anxious");
  assert.equal(ctx().listing, false);
  assert.equal(ctx().half, "unpleasant");
});

test("a word of the user's own is announced with no place", async () => {
  const { actor, emitted } = await start({ intensity: "70" });
  actor.send({ type: "_type", text: "Glum " });
  actor.send({ type: "_take", key: "Tab" });
  assert.deepEqual(emitted, [{ for: "feeling", emotion: "Glum", energy: null, pleasantness: null, intensity: 70, mapped: false }]);
});

test("Escape closes the list and the field shows the picked word again, announcing nothing", async () => {
  const { actor, emitted, ctx } = await start({ emotion: "anxious", intensity: "80" });
  assert.equal(ctx().emotion, "Anxious", "the attribute's word is kept in the grid's spelling");
  actor.send({ type: "_type", text: "sa" });
  actor.send({ type: "_drop" });
  assert.equal(ctx().typed, "Anxious");
  assert.equal(ctx().listing, false);
  actor.send({ type: "_take", key: "Enter" });
  assert.deepEqual(emitted, []);
});

test("leaving the field closes the list and coming back lists the word not taken yet", async () => {
  const { actor, ctx } = await start({ emotion: "Calm" });
  actor.send({ type: "_type", text: "pro" });
  actor.send({ type: "_blur" });
  assert.equal(ctx().listing, false);
  actor.send({ type: "_focus" });
  assert.equal(ctx().listing, true);
  actor.send({ type: "_drop" });
  actor.send({ type: "_focus" });
  assert.equal(ctx().listing, false, "the picked word itself lists nothing");
});

test("Enter in an emptied field clears the word and announces it", async () => {
  const { actor, emitted, ctx } = await start({ emotion: "Sad", intensity: "40" });
  actor.send({ type: "_type", text: "" });
  actor.send({ type: "_take", key: "Tab" });
  assert.deepEqual(emitted, [], "Tab leaves an emptied field alone");
  actor.send({ type: "_take", key: "Enter" });
  assert.deepEqual(emitted, [{ for: "feeling", emotion: "", energy: null, pleasantness: null, intensity: 40, mapped: false }]);
  assert.equal(ctx().emotion, "");
});

test("a word picked on the grid is announced, and the half follows it", async () => {
  const { actor, emitted, ctx } = await start();
  actor.send({ type: "_map" });
  assert.equal(ctx().open, true);
  actor.send({ type: "_pick", word: "Hopeful" });
  assert.equal(ctx().half, "pleasant");
  assert.deepEqual(emitted, [{ for: "feeling", emotion: "Hopeful", energy: 0.2, pleasantness: 0.6, intensity: 50, mapped: true }]);
  actor.send({ type: "_half", half: "unpleasant" });
  assert.equal(ctx().half, "unpleasant");
  actor.send({ type: "_half", half: "sideways" });
  assert.equal(ctx().half, "unpleasant");
  actor.send({ type: "_shut" });
  assert.equal(ctx().open, false);
});

test("the slider announces only when let go, and only once a word is picked", async () => {
  const { actor, emitted, ctx } = await start();
  actor.send({ type: "_slide", value: "30" });
  assert.equal(ctx().sliding, 30);
  actor.send({ type: "_rate", value: "30" });
  assert.deepEqual(emitted, [], "with no word there is nothing to announce");
  assert.equal(ctx().intensity, 30);
  actor.send({ type: "_pick", word: "Lonely" });
  assert.deepEqual(emitted.map((e) => e.intensity), [30], "the strength set before rides the pick");
  actor.send({ type: "_slide", value: "60" });
  actor.send({ type: "_slide", value: "65" });
  assert.equal(emitted.length, 1, "dragging announces nothing");
  actor.send({ type: "_rate", value: "65" });
  assert.deepEqual(emitted.at(-1), { for: "feeling", emotion: "Lonely", energy: -0.6, pleasantness: -0.2, intensity: 65, mapped: true });
  assert.equal(ctx().sliding, null);
});

test("with fixed only the slider counts: a pick is ignored and the re-rating is announced for the given word", async () => {
  const { actor, emitted, ctx } = await start({ instance: "again", emotion: "Anxious", fixed: true, before: "80" });
  assert.equal(ctx().before, 80);
  assert.equal(ctx().intensity, null);
  actor.send({ type: "_pick", word: "Calm" });
  actor.send({ type: "_type", text: "ca" });
  actor.send({ type: "_take", key: "Enter" });
  assert.deepEqual(emitted, []);
  actor.send({ type: "_rate", value: "35" });
  assert.deepEqual(emitted, [{ for: "again", emotion: "Anxious", energy: 0.6, pleasantness: -0.6, intensity: 35, mapped: true }]);
});

test("later attribute changes replace what is shown, announcing nothing", async () => {
  const { actor, emitted, ctx } = await start({ emotion: "Sad", intensity: "40" });
  actor.send({ type: "_attributes", emotion: "Proud", intensity: "90", fixed: false, before: null });
  assert.deepEqual([ctx().emotion, ctx().typed, ctx().intensity, ctx().half], ["Proud", "Proud", 90, "pleasant"]);
  actor.send({ type: "_type", text: "ca" });
  actor.send({ type: "_attributes", emotion: "Calm", intensity: null, fixed: false, before: null });
  assert.equal(ctx().typed, "ca", "a word being typed stays");
  assert.equal(ctx().intensity, null);
  assert.deepEqual(emitted, []);
});

test("a picker without an id names itself, and Vim keys follow settings", async () => {
  assert.equal(payloadOf({ instance: null, emotion: "", intensity: null }).for, "emotion-picker");
  const { actor, ctx } = await start({}, { vimKeys: true });
  assert.equal(ctx().vimKeys, true);
  actor.send({ type: "settings.changed", vimKeys: false });
  assert.equal(ctx().vimKeys, false);
  const none = await start();
  assert.equal(none.ctx().vimKeys, false, "with no settings on the page Vim keys stay off");
});
