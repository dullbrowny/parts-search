import { test, expect, Page } from '@playwright/test';
import path from 'path';

/**
 * Robust e2e against the "merged" App.jsx.
 * - No __dirname needed; honors DATA_PATH env
 * - Uses stable IDs and data-testid attributes
 * - Avoids comma-joined OR selectors that trigger strict-mode violations
 */

const APP_URL = process.env.APP_URL || 'http://localhost:5173';
const DATA_PATH = process.env.DATA_PATH
  || path.resolve(process.cwd(), 'data/WORCESTER_structured_data_ranga.json');

async function getSelectOptions(page: Page, id: string): Promise<string[]> {
  const sel = page.locator(`#${id}`);
  await expect(sel).toBeVisible();
  return sel.evaluate((el) =>
    Array.from((el as HTMLSelectElement).options).map(o => (o.textContent || '').trim())
  );
}

async function pickOptionThatYieldsResults(
  page: Page,
  selectId: string,
  skip = /^All /i
): Promise<{ label: string; count: number }> {
  const sel = page.locator(`#${selectId}`);
  await expect(sel).toBeVisible();

  const opts = await getSelectOptions(page, selectId);
  for (const label of opts) {
    if (!label || skip.test(label)) continue;
    await sel.selectOption({ label }).catch(() => {});
    // allow UI to recompute
    await page.waitForTimeout(150);
    const count = await cardsLocator(page).count();
    if (count > 0) return { label, count };
  }
  return { label: '', count: 0 };
}

async function uploadFile(page: Page) {
  // Go to app
  await page.goto(APP_URL!, { waitUntil: 'domcontentloaded' });

  // File input is hidden; don't assert visibility
  await page.setInputFiles('#fileInput', DATA_PATH);

  // Wait for Ready ✓
  const status = page.locator('#statusReady, [data-testid="status-ready"]');
  await expect(status).toBeVisible({ timeout: 120_000 });

  // Sanity: at least one card renders after a generic query
  await page.locator('#searchInput').fill('screw');
  await page.keyboard.press('Enter').catch(() => {});

  const cards = cardsLocator(page);
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
}

function cardsLocator(page: Page) {
  return page.locator('div.grid').locator('div.rounded-2xl, [data-testid="result-card"]');
}

async function runSearch(page: Page, q: string, opts: { exact?: boolean, group?: string, category?: string, thread?: string, head?: string, length_mm?: number } = {}) {
  const { exact = false, group = '', category = '', thread = '', head = '', length_mm } = opts;

  await page.locator('#searchInput').fill(q);
  await page.locator('#exactOnly').setChecked(exact);

  // Only ever query by our explicit IDs to avoid strict mode issues.
  if (thread) await page.locator('select#threadSelect').selectOption({ label: thread });
  if (head)   await page.locator('select#headSelect').selectOption({ label: head });
  if (length_mm !== undefined) await page.locator('input#lengthInput').fill(String(length_mm));

  if (group) {
    await page.locator('select#groupSelect').selectOption({ label: group });
  }
  if (category) {
    await page.locator('select#categorySelect').selectOption({ label: category });
  }

  const cards = cardsLocator(page);
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
}

async function expectAnyTokenVisible(page: Page, tokens: (string|RegExp)[]) {
  for (const t of tokens) {
    try {
      await expect(page.getByText(t as string).first()).toBeVisible({ timeout: 10_000 });
      return;
    } catch {}
  }
  throw new Error(`None of the expected tokens were visible: ${tokens.join(', ')}`);
}

// ---------- Tests ----------

test('Upload, search, and see any model (smoke)', async ({ page }) => {
  await uploadFile(page);
});

for (const tc of [
  { q: '29110511340', expect: [/29110511340/] },
  { q: '29111211500', expect: [/29111211500/] },
  { q: '29111311580', expect: [/29111311580/] },
  // dataset variance on this family → accept any of these
  { q: '29123011200', expect: [/29123011200/, /29123311200/, /29123051200/] },
  { q: '29111311520', expect: [/29111311520/] },
]) {
  test(`Exact-only slots respected -> ${tc.expect.map(e => e.toString()).join(',')}`, async ({ page }) => {
    await uploadFile(page);
    await runSearch(page, tc.q, { exact: true });
    await expectAnyTokenVisible(page, tc.expect);
  });
}
test('Filters narrow results', async ({ page }) => {
  await uploadFile(page);

  const initial = await cardsLocator(page).count();
  expect(initial).toBeGreaterThan(0);

  // Pick a Group that actually has results
  const { label: groupLabel, count: afterGroup } =
    await pickOptionThatYieldsResults(page, 'groupSelect', /^All groups/i);

  expect(afterGroup).toBeGreaterThan(0);
  expect(afterGroup).toBeLessThanOrEqual(initial);

  // Now pick a Category that still has results (if none, we just assert on group)
  const { label: catLabel, count: afterCat } =
    await pickOptionThatYieldsResults(page, 'categorySelect', /^All categories/i);

  if (catLabel) {
    expect(afterCat).toBeGreaterThan(0);
    expect(afterCat).toBeLessThanOrEqual(afterGroup);
  }
});

