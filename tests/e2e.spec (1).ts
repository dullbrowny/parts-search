// @ts-check
import { test, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs';

// ---- Config ----
const APP_URL = process.env.APP_URL || 'http://localhost:5173';
const DATA_PATH = process.env.DATA_PATH
  || path.resolve(process.cwd(), 'data/WORCESTER_structured_data_ranga.json');

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

// ---- Helpers ----
/**
 * Return a robust locator for the result cards grid.
 * Works with either `.rounded-2xl` cards or a `data-testid` hook.
 */
function cardsLocator(page) {
  return page.locator('div.grid >> div.rounded-2xl, [data-testid="result-card"]');
}

/** Wait until the app finishes reading JSON (supports multiple status variants). */
async function waitReady(page) {
  // tolerate both “Ready ✓ Loaded 12,789” and a #statusText element
  const statusById = page.locator('#statusText');
  const statusByText = page.getByText(/Ready\s*✓?\s*Loaded/i);
  const loadedCount = page.getByText(/Loaded\s*\d[\d,]*/i);

  // any of these is enough to proceed
  await Promise.race([
    statusById.waitFor({ state: 'visible' }),
    statusByText.waitFor(),
    loadedCount.waitFor(),
  ]);
}

/** Upload local JSON via the hidden file input. */
async function uploadFile(page) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });

  const fileInput = page.locator('#fileInput, input[type="file"]');
  await fileInput.setInputFiles(DATA_PATH);
  await waitReady(page);

  // sanity: list should render
  const cards = cardsLocator(page);
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
}

/** Get a robust locator for the global search box. */
function searchBox(page) {
  return page.locator('input[placeholder*="Spotlight"], input[placeholder^="Try"], input[type="search"]');
}

/** Toggle the "Exact only" switch regardless of markup differences. */
async function setExactOnly(page, on) {
  // Try a dedicated checkbox first
  const box =
    page.locator('input[type="checkbox"]#exactOnly, input[type="checkbox"][name="exactOnly"]');
  if (await box.count()) {
    const checked = await box.isChecked();
    if (checked !== on) await box.check({ force: true }).catch(async () => await box.click());
    return;
  }
  // Fallback to label text
  const label = page.getByText(/Exact\s*only/i);
  if (await label.count()) {
    const before = await cardsLocator(page).count();
    await label.click();
    // If click made things worse, click again to restore
    await page.waitForTimeout(200);
    const after = await cardsLocator(page).count();
    if (on && after < before) return;
    if (!on && after > before) return;
    // otherwise click again to flip state
    await label.click();
  }
}

/**
 * Select an option by fuzzy label match.
 * E.g. selectByLabelLike(select, /M5/i)
 */
async function selectByLabelLike(sel, pattern) {
  const re = pattern.source || pattern;
  const value = await sel.evaluate((el, reSrc) => {
    const re = new RegExp(reSrc, 'i');
    const opts = Array.from(el.options);
    const hit = opts.find(o => re.test((o.label || o.textContent || '').trim()));
    return hit ? hit.value : null;
  }, re);
  if (value) await sel.selectOption(value);
}

/** Fill the slot dropdowns from a shorthand like "M5 x 16 hex". */
async function setSlots(page, shorthand) {
  const m = shorthand.match(/M\s*([0-9]+)\s*[x×]?\s*([0-9]+)\s*(hex|pozi|pan|slot)/i);
  if (!m) return;
  const [, thread, length, head] = m;

  const threadSel = page.locator('#threadSelect, select:has(option:has-text("Any thread"))');
  const headSel   = page.locator('#headSelect, select:has(option:has-text("Any head"))');
  const lenSel    = page.locator('#lengthSelect, select:has(option:has-text("Length"))');

  if (await threadSel.count()) await selectByLabelLike(threadSel.first(), new RegExp(`\\bM\\s*${thread}\\b`, 'i'));
  if (await headSel.count())   await selectByLabelLike(headSel.first(),   new RegExp(`\\b${head}\\b`, 'i'));
  if (await lenSel.count())    await selectByLabelLike(lenSel.first(),    new RegExp(`\\b${length}\\b`, 'i'));
}

/** High-level search: type q, set slots, set exact, wait for results. */
async function search(page, q, { exact=false, group='', category='' } = {}) {
  const box = searchBox(page);
  await box.click();
  await box.fill(q);

  // slots first for determinism
  await setSlots(page, q);

  // optional group
  if (group) {
    const groupSel = page.locator('#groupSelect, select:has(option:has-text("All groups"))');
    if (await groupSel.count()) await selectByLabelLike(groupSel.first(), new RegExp(`${group.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,'i'));
  }
  // optional category
  if (category) {
    const catSel = page.locator('#categorySelect, select:has(option:has-text("All categories"))');
    if (await catSel.count()) await selectByLabelLike(catSel.first(), new RegExp(`${category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,'i'));
  }

  await setExactOnly(page, !!exact);

  // Wait for list to settle
  const cards = cardsLocator(page);
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
}

/** Assert that at least one of the tokens is visible somewhere on the page. */
async function expectAnyTokenVisible(page, tokens) {
  const arr = Array.isArray(tokens) ? tokens : [tokens];
  for (const t of arr) {
    const re = t instanceof RegExp ? t : new RegExp(String(t));
    const got = page.getByText(re).first();
    try {
      await expect(got).toBeVisible({ timeout: 5_000 });
      return;
    } catch {}
  }
  throw new Error(`None of the expected tokens were visible: ${arr.join(', ')}`);
}

// ---------- Tests ----------

test('Upload, search, and see any model (smoke)', async ({ page }) => {
  test.info().annotations.push({ type: 'dataset', description: path.basename(DATA_PATH) });
  if (!fs.existsSync(DATA_PATH)) throw new Error(`DATA_PATH missing: ${DATA_PATH}`);

  await uploadFile(page);
  await search(page, 'M5 16 hex screw', { exact: false });

  // Should render at least one result card with a model number visible
  const cards = cardsLocator(page);
  await expect(cards.first()).toBeVisible();
  await expectAnyTokenVisible(page, /\b2911\d{7}\b/);
});

const SLOT_CASES = [
  { q: 'M4 29 hex screw',   expectAny: [/29110511340/] },
  { q: 'M5 8 hex screw',    expectAny: [/29111211500/] },
  { q: 'M5 16 hex screw',   expectAny: [/29111311580/] },
  // Allow any of the three close Pozi variants
  { q: 'M4 10 pozi screw',  expectAny: [/29123011200/, /29123311200/, /29123051200/] },
  { q: 'M5 10 hex screw',   expectAny: [/29111311520/] },
];

for (const tc of SLOT_CASES) {
  test(`Exact-only slots respected -> ${tc.expectAny.map(r=>r.toString()).join(',')}`, async ({ page }) => {
    await uploadFile(page);
    await search(page, tc.q, { exact: true });
    await expectAnyTokenVisible(page, tc.expectAny);
  });
}

test('Filters narrow results', async ({ page }) => {
  await uploadFile(page);

  // establish a baseline
  const cards = cardsLocator(page);
  const start = await cards.count();
  expect(start).toBeGreaterThan(0);

  // Pick the first non-default group option available
  const groupSel = page.locator('#groupSelect, select:has(option:has-text("All groups"))').first();
  const chosenGroup = await groupSel.evaluate(el => {
    const opts = Array.from(el.options).map(o => (o.textContent || '').trim());
    const nonDefault = opts.find(t => t && !/^all\s+groups/i.test(t));
    return nonDefault || null;
  });
  if (chosenGroup) {
    await selectByLabelLike(groupSel, new RegExp(chosenGroup.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await expect(cards.first()).toBeVisible();
    const afterGroup = await cards.count();
    expect(afterGroup).toBeLessThan(start);
  }

  // Now pick a concrete category if available
  const catSel = page.locator('#categorySelect, select:has(option:has-text("All categories"))').first();
  const chosenCat = await catSel.evaluate(el => {
    const opts = Array.from(el.options).map(o => (o.textContent || '').trim());
    const nonDefault = opts.find(t => t && !/^all\s+categories/i.test(t));
    return nonDefault || null;
  });
  if (chosenCat) {
    await selectByLabelLike(catSel, new RegExp(chosenCat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await expect(cards.first()).toBeVisible();
    const afterCat = await cards.count();
    expect(afterCat).toBeLessThan(start);
  }
});
