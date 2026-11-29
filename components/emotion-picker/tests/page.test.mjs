import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

// What only a browser shows: the field's list and its keys, the grid's keys in and out, the
// phone's half grid, and the fixed slider. What a pick announces is tested in Node, against
// the machine.
assert.ok(process.env.UNBLENT_KIT, "UNBLENT_KIT must be set (checks/check.py sets it)");
const { ENGINES, until, watch } = await import(process.env.UNBLENT_KIT);

const BASE_URL = process.env.UNBLENT_URL;
assert.ok(BASE_URL, "UNBLENT_URL must be set");
const PAGE = `${BASE_URL}/workshop/design/emotion-picker`;

async function open(browser, { phone = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
  context.setDefaultTimeout(4000);
  if (phone) await context.addInitScript(() => localStorage.setItem("viewport", "phone"));
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto(PAGE, { waitUntil: "domcontentloaded" });
  const picker = page.locator("emotion-picker#feeling");
  await picker.locator("input.line").waitFor();
  return { context, page, problems, picker };
}

const inPicker = (page, id, fn) =>
  page.evaluate(([id, fn]) => new Function("root", `return (${fn})(root)`)(document.getElementById(id).shadowRoot), [id, fn.toString()]);

// The suggestion rows, by their words, with the chosen one starred.
const rows = (page) => inPicker(page, "feeling", (root) => [...root.querySelectorAll(".row")].map((r) => (r.classList.contains("cur") ? "*" : "") + r.querySelector(".nm").textContent));

// The grid word that holds the keyboard, or what else does.
const at = (page) =>
  inPicker(page, "feeling", (root) => {
    const el = root.activeElement;
    if (!el) return null;
    return el.matches(".w") ? el.textContent.trim() : el.matches("input.line") ? "field" : el.textContent.trim();
  });

for (const engine of ENGINES) {
  describe(`emotion-picker in ${engine.name}`, { timeout: 30000 }, () => {
    let browser;
    before(async () => {
      browser = await engine.launch();
    }, { timeout: 20000 });
    after(async () => {
      await browser?.close();
    }, { timeout: 15000 });

    // Browser: focus and keys.
    test(`the field lists feelings as typed, the keys choose and take one, and Escape puts the word back in ${engine.name}`, async () => {
      const { context, page, problems, picker } = await open(browser);
      try {
        const field = picker.locator("input.line");
        await field.click();
        await page.keyboard.type("an");
        await until(async () => (await rows(page)).length === 4);
        assert.deepEqual(await rows(page), ["*Anxious", "Angry", "Panicked", "Use “an”"]);
        assert.equal(await picker.locator(".row mark").first().textContent(), "An", "the typed part is marked");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Control+n");
        assert.equal((await rows(page))[2], "*Panicked");
        await page.keyboard.press("Control+p");
        await page.keyboard.press("ArrowUp");
        assert.equal((await rows(page))[0], "*Anxious", "each move has its way back");
        await page.keyboard.press("ArrowUp");
        assert.equal((await rows(page))[3], "*Use “an”", "the choice wraps to the last row");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await until(async () => (await field.inputValue()) === "Angry");
        assert.equal(await picker.locator(".row").count(), 0);
        assert.equal(await picker.locator(".where").textContent(), "Angry · high energy, unpleasant");
        assert.equal(await picker.locator(".pct").textContent(), "50%", "a picked word starts at 50");
        await page.keyboard.press("Control+a");
        await page.keyboard.type("sa");
        await until(async () => (await rows(page)).length > 0);
        await page.keyboard.press("Escape");
        await until(async () => (await field.inputValue()) === "Angry");
        assert.equal(await picker.locator(".row").count(), 0);
        await page.keyboard.press("Control+a");
        await page.keyboard.type("Glum");
        await until(async () => (await rows(page)).join() === "*Use “Glum”");
        await page.keyboard.press("Tab");
        await until(async () => (await picker.locator(".where").textContent()) === "Glum · your own word, not in the grid");
        assert.equal(await at(page), "field", "Tab takes the row and keeps the keyboard in the field");
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: focus and keys.
    test(`the grid opens, the arrows move one word and back, Enter picks, and Escape returns to the field in ${engine.name}`, async () => {
      const { context, page, problems, picker } = await open(browser);
      try {
        const toggle = picker.locator(".mapbtn");
        await toggle.click();
        await toggle.focus();
        assert.equal(await toggle.textContent().then((t) => t.trim()), "Hide feelings");
        assert.equal(await picker.locator(".w").count(), 36);
        await page.keyboard.press("Tab");
        assert.equal(await at(page), "Enraged", "with no word picked, Tab enters the grid at its first word");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        assert.equal(await at(page), "Surprised", "a move crosses the gap between the halves");
        await page.keyboard.press("ArrowLeft");
        assert.equal(await at(page), "Stressed");
        await page.keyboard.press("ArrowDown");
        assert.equal(await at(page), "Nervous");
        await page.keyboard.press("ArrowUp");
        assert.equal(await at(page), "Stressed", "each move has its way back");
        await page.keyboard.press("ArrowUp");
        assert.equal(await at(page), "Stressed", "the edge stops the move");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Enter");
        await until(async () => (await picker.locator("input.line").inputValue()) === "Anxious");
        assert.equal(await at(page), "Anxious", "the picked word keeps the keyboard");
        assert.deepEqual(await picker.locator(".w.picked").allTextContents(), ["Anxious"]);
        assert.equal(await picker.locator(".w.hi").count(), 8, "its neighbours are lit");
        await page.keyboard.press("Escape");
        await until(async () => (await at(page)) === "field");
        assert.equal(await picker.locator(".map").count(), 0, "Escape closes the grid");
        assert.equal(await toggle.textContent().then((t) => t.trim()), "Show all feelings");
        await toggle.click();
        await toggle.focus();
        await page.keyboard.press("Tab");
        assert.equal(await at(page), "Anxious", "Tab enters the grid at the picked word");
        await page.keyboard.press("Shift+Tab");
        assert.equal(await at(page), "Hide feelings");
        await page.keyboard.press("Enter");
        assert.equal(await picker.locator(".map").count(), 0, "Hide feelings closes the grid");
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: rendering and layout.
    test(`on a phone the grid shows one half, three words wide, behind Unpleasant | Pleasant in ${engine.name}`, async () => {
      const { context, page, problems, picker } = await open(browser, { phone: true });
      try {
        await picker.locator(".mapbtn").click();
        const shown = () =>
          inPicker(page, "feeling", (root) =>
            [...root.querySelectorAll(".w")].filter((w) => w.offsetParent).map((w) => {
              const { left, height } = w.getBoundingClientRect();
              return { word: w.textContent.trim(), left: Math.round(left), height };
            }),
          );
        const unpleasant = await shown();
        assert.equal(unpleasant.length, 18);
        assert.equal(new Set(unpleasant.map((w) => w.left)).size, 3, "three words wide");
        assert.ok(unpleasant.every((w) => w.height >= 40), "each word is a 40px target");
        assert.ok(unpleasant.some((w) => w.word === "Anxious") && !unpleasant.some((w) => w.word === "Calm"));
        await picker.getByRole("button", { name: "Pleasant", exact: true }).click();
        await until(async () => (await shown()).some((w) => w.word === "Calm"));
        assert.ok(!(await shown()).some((w) => w.word === "Anxious"));
        await picker.locator(".w", { hasText: "Surprised" }).focus();
        await page.keyboard.press("ArrowLeft");
        await until(async () => (await at(page)) === "Stressed");
        assert.ok((await shown()).some((w) => w.word === "Anxious"), "a move past the half turns to the other half");
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });

    // Browser: rendering and layout.
    test(`with fixed only the slider shows, unset until moved, with the earlier rating marked in ${engine.name}`, async () => {
      const { context, page, problems } = await open(browser);
      try {
        const again = page.locator("emotion-picker#again");
        assert.equal(await again.locator("input.line").count(), 0);
        assert.equal(await again.locator(".mapbtn").count(), 0);
        assert.equal(await again.locator(".cap").textContent(), "How strong now");
        assert.equal(await again.locator(".pct").textContent(), "–");
        const { track, mark } = await inPicker(page, "again", (root) => {
          const r = root.querySelector("input[type=range]").getBoundingClientRect();
          const m = root.querySelector(".was").getBoundingClientRect();
          return { track: { left: r.left, width: r.width }, mark: m.left + m.width / 2 };
        });
        const share = (mark - track.left) / track.width;
        assert.ok(share > 0.75 && share < 0.82, `the was mark stands at 80: ${share}`);
        await again.locator("input[type=range]").focus();
        await page.keyboard.press("ArrowLeft");
        await until(async () => (await again.locator(".pct").textContent()) === "45%");
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    });
  });
}
