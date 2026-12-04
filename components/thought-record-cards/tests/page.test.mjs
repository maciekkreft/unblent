import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

// What only a browser shows: the folded card and the open sheet as drawn, side by side on a
// wide page and one under the other on a narrow one; a sheet left open stays open after a
// reload; the keyboard path through the cards, the boxes and the trap chips, both ways; the
// two emotion pickers the sheet draws; the suggested trap's tag; an earlier day read only;
// and Delete with its Undo. The decisions are tested in Node. A thought record is added
// here through the server's API, so each test starts from the records it names; + Add sheet's
// way in is sheet-picker's test.
assert.ok(process.env.UNBLENT_KIT, "UNBLENT_KIT must be set (checks/check.py sets it)");
const { ENGINES, until, watch, signedIn, forgeCookie } = await import(process.env.UNBLENT_KIT);

const BASE_URL = process.env.UNBLENT_URL;
assert.ok(BASE_URL, "UNBLENT_URL must be set");
const PAGE = `${BASE_URL}/workshop/design/thought-records`;

const VIM_ON = JSON.stringify({ nav: [], viewportSwitchHidden: false, layoutSwitchHidden: false, arranging: true, vimKeys: true });
const MIND = "01M6F0VJ1BAWPA1K3D771AQ3EJ";
const LABEL = "01M6F0VJ1F46R9Z1PBTNCK806B";
const QUESTION = "01M6F0VJ1JRXDB4YJK2Z78V2AW";
const ANXIOUS = { word: "Anxious", energy: 0.6, pleasantness: -0.6, mapped: true };
const EMPTY = { situation: "", thought: "", emotion: null, before: null, trap: null, suggestion: null, balanced: "", after: null };

const dayOf = (ms) => {
  const at = new Date(ms);
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};
// Today's journal day: it ends at 2:00 the next night (13, Journal).
const today = () => dayOf(Date.now() - 2 * 3600e3);

const inCards = (page, fn) =>
  page.evaluate((fn) => new Function("root", `return (${fn})(root)`)(document.querySelector("thought-record-cards").shadowRoot), fn.toString());
// Where the keyboard is: a box by its field, a chip by its name, or a button by its class.
const at = (page) =>
  inCards(page, (root) => {
    const el = root.activeElement;
    return el?.closest(".box")?.dataset.field ?? (el?.classList.contains("chip") ? el.textContent.trim() : el?.className.split(" ")[0] ?? null);
  });

// A fresh account with the given thought records for today, the feature shown (it is held
// back until released) and, with `vim`, Vim keys on.
async function open(browser, records = [], { vim = false, width = 900, day = today() } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } });
  context.setDefaultTimeout(4000);
  await signedIn(context, forgeCookie("thought-records"));
  for (const [id, parts] of records) {
    const put = await context.request.put(`${BASE_URL}/api/thought-records/${id}`, { data: { day, ...EMPTY, ...parts } });
    assert.ok(put.ok());
  }
  const features = ["thought-records"];
  await context.route(/\/api\/flags$/, (route) => route.fulfill({ json: { off: [], hidden: [], released: features, shown: features } }));
  if (vim) await context.addInitScript((v) => localStorage.setItem("settings", v), VIM_ON);
  const page = await context.newPage();
  const problems = watch(page);
  return { context, page, problems, cards: page.locator("thought-record-cards") };
}

const flat = (text) => text.replace(/\s+/g, " ").trim();

for (const engine of ENGINES.filter((e) => e.name === "webkit")) {
  describe(`thought-record-cards in ${engine.name}`, { timeout: 30000 }, () => {
    let browser;
    before(async () => {
      browser = await engine.launch();
    }, { timeout: 20000 });
    after(async () => {
      await browser?.close();
    }, { timeout: 15000 });

    // Browser: rendering and layout.
    test("a card says the situation, the thought, the balanced thought and the shift; a sheet puts two boxes side by side, one under the other when narrow", async () => {
      const full = { situation: "Moved the 1:1", thought: "She is unhappy", balanced: "She moved others", emotion: ANXIOUS, before: 80, after: 35, trap: MIND };
      const { context, page, problems, cards } = await open(browser, [
        ["01K7TEST0000000000000TRW01", full],
        ["01K7TEST0000000000000TRW02", { thought: "Tomorrow", emotion: ANXIOUS, before: 60, suggestion: { option: LABEL, sure: false } }],
      ]);
      try {
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await until(async () => (await cards.locator(".card .shift").count()) === 2 && /Jumping to conclusions/.test(await cards.locator(".card").first().innerText()));
        assert.equal(flat(await cards.locator(".card").first().innerText()), "THOUGHT RECORD Moved the 1:1 She is unhappy Balanced She moved others Anxious 80% → 35% · Jumping to conclusions");
        assert.equal(await cards.locator(".card .down").count(), 1, "the lower rating is marked");
        assert.equal(flat(await cards.locator(".card").nth(1).locator(".shift").innerText()), "Anxious 60% · Not sure Labeling");
        assert.equal(await cards.locator(".card .tag.unsure").count(), 1);
        await cards.locator(".card").first().click();
        const box = (field) => cards.locator(`.field.${field}`).boundingBox();
        const [s, t] = [await box("situation"), await box("thought")];
        assert.ok(s.x + s.width <= t.x && Math.abs(s.y - t.y) < 1, "side by side");
        await page.setViewportSize({ width: 390, height: 1000 });
        await until(async () => (await box("situation")).y + (await box("situation")).height <= (await box("thought")).y);
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: a reload against real storage.
    test("a sheet left open is open after a reload with what was typed; Escape folds it onto its card", async () => {
      const { context, page, problems, cards } = await open(browser, [["01K7TEST0000000000000TRR01", { situation: "Dinner" }]]);
      try {
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await cards.locator(".card").click();
        await until(async () => (await at(page)) === "situation");
        await page.keyboard.press("End");
        await page.keyboard.type(" late");
        await page.keyboard.press("Tab");
        await until(async () => (await at(page)) === "thought");
        await page.reload({ waitUntil: "domcontentloaded" });
        const situation = cards.locator('.box[data-field="situation"] .cm-content');
        await until(async () => (await situation.innerText().catch(() => "")) === "Dinner late");
        await situation.click();
        await page.keyboard.press("Escape");
        await until(async () => (await at(page)) === "card");
        assert.match(await cards.locator(".card").innerText(), /Dinner late/);
        await page.reload({ waitUntil: "domcontentloaded" });
        await cards.locator(".card").waitFor();
        assert.equal(await cards.locator(".sheet").count(), 0, "folded stays folded");
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: focus and keys.
    test("with Vim keys on, j and k step through the cards and the boxes both ways, the first Escape leaves insert mode, o adds", async () => {
      const { context, page, problems, cards } = await open(browser, [
        ["01K7TEST0000000000000TRK01", { situation: "One", thought: "t1" }],
        ["01K7TEST0000000000000TRK02", { situation: "Two" }],
      ], { vim: true });
      try {
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await until(async () => (await cards.locator(".card").count()) === 2);
        const press = async (key, want) => {
          await page.keyboard.press(key);
          await until(async () => (await at(page)) === want);
        };
        await page.evaluate(() => document.querySelector("thought-record-cards").focus());
        await until(async () => (await at(page)) === "card");
        const on = () => inCards(page, (root) => root.activeElement?.dataset.id);
        const first = await on();
        await press("j", "card");
        assert.notEqual(await on(), first);
        await press("k", "card");
        assert.equal(await on(), first);
        await press("j", "card");
        await press("Enter", "situation");
        await press("Escape", "situation");
        assert.equal(await cards.locator(".sheet").count(), 1, "the first Escape only left insert mode");
        await press("k", "card");
        await press("j", "situation");
        await press("j", "thought");
        await press("j", "balanced");
        await press("k", "thought");
        await press("k", "situation");
        await press("Escape", "card");
        assert.equal(await cards.locator(".sheet").count(), 0);
        await press("o", "situation");
        assert.equal(await cards.locator(".sheet").count(), 1, "o opened a new thought record");
        await page.keyboard.type("New");
        await page.keyboard.press("Escape");
        await press("Escape", "card");
        await until(async () => (await cards.locator(".card").count()) === 3);
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: focus and keys.
    test("the trap chips move with ← and →, and h and l with Vim keys on, and Enter chooses one", async () => {
      const { context, page, problems, cards } = await open(browser, [["01K7TEST0000000000000TRC01", { thought: "She hates me" }]], { vim: true });
      try {
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await cards.locator(".card").click();
        await cards.locator(".chip").first().waitFor();
        await cards.locator(".chip").first().focus();
        const press = async (key, want) => {
          await page.keyboard.press(key);
          await until(async () => (await at(page)) === want);
        };
        await press("ArrowLeft", "All-or-nothing thinking");
        await press("ArrowRight", "Overgeneralization");
        await press("l", "Mental filter");
        await press("h", "Overgeneralization");
        await page.keyboard.press("Enter");
        await until(async () => (await cards.locator(".chip.picked").innerText().catch(() => "")) === "Overgeneralization");
        await press("Tab", "balanced");
        await page.keyboard.press("Shift+Tab");
        await until(async () => (await at(page)) === "Overgeneralization");
        await press("Escape", "card");
        await until(async () => /Overgeneralization/.test(await cards.locator(".card .shift").innerText().catch(() => "")));
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Jev is answered through page.route, so no real request is made, and the account is told
    // it has a key.
    // Browser: rendering and layout.
    test("once the thought is written and left, the suggested trap is tagged with a line saying what it is, gone once a chip is pressed", async () => {
      const { context, page, problems, cards } = await open(browser, [["01K7TEST0000000000000TRS01", { situation: "Late reply" }]]);
      try {
        await page.route("**/api/llm", async (route) => {
          const res = await route.fetch();
          const json = await res.json();
          await route.fulfill({ response: res, json: { ...json, jev: { ...json.jev, keySet: true }, decider: { ...json.decider, ready: true } } });
        });
        await page.route("**/api/llm/decide", (route) => route.fulfill({ json: { answers: [{ id: QUESTION, p: 0.92, choice: MIND }], inputTokens: 1, ms: 1 } }));
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await cards.locator(".card").click();
        await cards.locator(".hint", { hasText: "The app suggests one once the thought is written." }).waitFor();
        await cards.locator('.box[data-field="thought"] .cm-content').click();
        await page.keyboard.type("She is ignoring me");
        await page.keyboard.press("Tab");
        const suggested = cards.locator(".chip.sugg");
        await suggested.waitFor();
        assert.equal(flat(await suggested.innerText()), "Jumping to conclusions Suggested");
        assert.match(await cards.locator(".why").innerText(), /^Jumping to conclusions: Reaches/);
        assert.equal(await cards.locator(".hint").count(), 0);
        await cards.locator(".chip", { hasText: "Labeling" }).click();
        await until(async () => (await cards.locator(".chip.sugg").count()) === 0 && (await cards.locator(".why").count()) === 0);
        assert.equal(await cards.locator(".chip.picked").innerText(), "Labeling");
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: a page's composition.
    test("a feeling picked in the sheet's picker brings the now picker, and the card shows how it changed", async () => {
      const { context, page, problems, cards } = await open(browser, [["01K7TEST0000000000000TRF01", { situation: "Call" }]]);
      try {
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await cards.locator(".card").click();
        assert.equal(await cards.locator("emotion-picker").count(), 1, "no now picker before a feeling");
        const field = cards.locator("emotion-picker:not([fixed]) input.line");
        // WebKit lists this view's host first in elementsFromPoint for a view drawn inside
        // it (8), which Playwright's hit check reads as covered; the real press lands.
        await field.click({ force: true });
        await page.keyboard.type("anxi");
        await page.keyboard.press("Enter");
        await cards.locator(".cap", { hasText: "Anxious now" }).waitFor();
        await cards.locator("emotion-picker[fixed]").waitFor();
        const slide = async (selector, value) => {
          const range = cards.locator(`${selector} input[type="range"]`);
          await range.evaluate((el, v) => {
            el.value = v;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }, String(value));
        };
        await slide("emotion-picker:not([fixed])", 80);
        await until(async () => (await cards.locator("emotion-picker[fixed]").getAttribute("before")) === "80");
        await slide("emotion-picker[fixed]", 30);
        await field.focus();
        // Escape in the picker's field, with no list open, is left to the sheet, which folds.
        await page.keyboard.press("Escape");
        await until(async () => flat(await cards.locator(".card .shift").innerText().catch(() => "")) === "Anxious 80% → 30%");
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // An earlier day and its thought record arrive through the APIs under the test's own login.
    // Browser: rendering and layout.
    test("an earlier day's thought record opens to be read, in words, with Close", async () => {
      const then = Date.now() - 3 * 864e5;
      const day = dayOf(then);
      const { context, page, problems, cards } = await open(
        browser,
        [["01K7TEST0000000000000TRE01", { situation: "Old", thought: "Never", emotion: ANXIOUS, before: 70, after: 20, trap: MIND }]],
        { day },
      );
      try {
        const put = await context.request.put(`${BASE_URL}/api/journal/days`, {
          data: { record: { id: "01J00000000000000000000DAY", day, text: "Earlier", editedAt: then }, baseVersion: null },
        });
        assert.equal(put.status(), 200);
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await page.locator("journal-days .row", { hasText: "Earlier" }).click();
        await cards.locator(".card").click();
        await cards.locator(".close").waitFor();
        await until(async () => (await at(page)) === "close");
        assert.equal(await cards.locator(".done, .delete, .chip, emotion-picker").count(), 0);
        assert.equal(flat(await cards.locator(".sheet .field", { hasText: "Feeling" }).innerText()), "FEELING Anxious 70%");
        assert.equal(flat(await cards.locator(".sheet .field", { hasText: "Thinking trap" }).innerText()), "THINKING TRAP Jumping to conclusions");
        assert.equal(flat(await cards.locator(".sheet .field", { hasText: "Anxious now" }).innerText()), "ANXIOUS NOW 20%");
        await cards.locator('.box[data-field="situation"]').click();
        await page.keyboard.type("zzz");
        assert.equal(await cards.locator('.box[data-field="situation"] .cm-content').innerText(), "Old");
        await cards.locator(".close").click();
        await cards.locator(".card").waitFor();
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: focus and keys.
    test("Delete, reached by Tab, moves the keyboard to the next card, and the notice's Undo brings the card back", async () => {
      const { context, page, problems, cards } = await open(browser, [
        ["01K7TEST0000000000000TRD01", { situation: "First", balanced: "Fair" }],
        ["01K7TEST0000000000000TRD02", { situation: "Second" }],
      ]);
      try {
        await page.goto(PAGE, { waitUntil: "domcontentloaded" });
        await cards.locator(".card").first().click();
        await cards.locator('.box[data-field="balanced"] .cm-content').click();
        await page.keyboard.press("Tab");
        assert.equal(await at(page), "delete", "Tab goes from the last part to Delete, then Done");
        await page.keyboard.press("Tab");
        assert.equal(await at(page), "done");
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Enter");
        await until(async () => (await cards.locator(".sheet").count()) === 0 && (await cards.locator(".card").count()) === 1);
        assert.equal(await at(page), "card", "the keyboard is on the next card");
        await page.locator("notice-stack .undo").click();
        await until(async () => (await cards.locator(".card").count()) === 2);
        assert.match(await cards.locator(".card").first().innerText(), /First/);
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  });
}
