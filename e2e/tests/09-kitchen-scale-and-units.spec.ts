import { expect, test, type Page } from '@playwright/test';
import { apiAs, signIn, STAFF, STAFF_PASSWORD } from '../support/restaurant';

const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

/** What the kitchen sees, by the screen it is on. Sizes in CSS px. */
const SCREENS = [
  { name: 'phone', width: 390, height: 844, columns: 1, dish: [12.5, 13.5] },
  { name: 'tablet-upright', width: 800, height: 1280, columns: 2, dish: [12.9, 13.5] },
  { name: 'ipad', width: 1180, height: 820, columns: 4, dish: [12.9, 13.5] },
  { name: 'laptop', width: 1912, height: 1000, columns: 4, dish: [13.3, 14] },
  { name: 'wall', width: 2560, height: 1440, columns: 4, dish: [15, 16] },
] as const;

test('the kitchen board fits its text and columns to the screen', async ({ browser, request }) => {
  const captain = await apiAs(request, STAFF.captain.username, STAFF_PASSWORD);
  const menu = await captain<{ items: { id: string; name: string }[] }>('GET', '/menu');
  const naan = menu.items.find((i) => i.name === 'Butter Naan')!;
  const order = await captain<{ id: string }>('POST', '/orders', { orderType: 'TAKEAWAY' });
  await captain('POST', `/orders/${order.id}/items`, {
    items: [{ menuItemId: naan.id, quantity: 2, specialNote: 'Less butter' }],
  });
  await captain('POST', `/orders/${order.id}/kots`);

  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, STAFF.chef.username);
  await page.goto('/kitchen');
  const card = page.getByRole('article').filter({ hasText: 'LESS BUTTER' });
  await expect(card).toBeVisible();
  const px = (selector: ReturnType<Page['locator']>, property: 'fontSize' | 'height') =>
    selector.evaluate((el, p) => parseFloat(getComputedStyle(el)[p]), property);

  for (const s of SCREENS) {
    await page.setViewportSize({ width: s.width, height: s.height });
    const dish = await px(card.getByText('Butter Naan', { exact: true }), 'fontSize');
    expect(dish, `${s.name}: dish`).toBeGreaterThanOrEqual(s.dish[0]);
    expect(dish, `${s.name}: dish`).toBeLessThanOrEqual(s.dish[1]);
    const button = await px(card.getByRole('button', { name: 'Accept' }), 'height');
    expect(button, `${s.name}: button`).toBeGreaterThanOrEqual(43);
    expect(button, `${s.name}: button`).toBeLessThanOrEqual(45);
    const tops = await page
      .locator('[data-column]')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(tops.filter((t) => t === tops[0]).length, `${s.name}: columns`).toBe(s.columns);
    // Nothing runs off the side.
    const spill = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(spill, `${s.name}: sideways scroll`).toBeLessThanOrEqual(0);
    await shot(page, `kds-${s.name}`);
  }
  await context.close();
});

test('stock is bought in a unit of the restaurant’s own', async ({ browser, request }) => {
  const store = await apiAs(request, STAFF.store.username, STAFF_PASSWORD);
  const page = await (
    await browser.newContext({ viewport: { width: 1366, height: 900 } })
  ).newPage();
  await signIn(page, STAFF.store.username);
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Add item' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add item' });
  await dialog.getByLabel(/^SKU/).fill('COLA-300');
  await dialog.getByLabel(/^Name \(English\)/).fill('Cola 300 ml');
  await dialog.getByRole('radio', { name: 'Pieces' }).click();
  await dialog.getByRole('button', { name: 'Add a unit' }).click();
  const add = page.getByRole('dialog', { name: 'Add a unit' });
  await add.getByLabel(/^Unit name/).fill('Crate');
  await add.getByLabel(/^How much is in 1 Crate/).fill('2');
  await add.getByLabel(/^Unit for How much/).selectOption({ label: 'dozen' });
  await expect(add.getByText('= 24 pc')).toBeVisible();
  await shot(page, 'unit-dialog');
  await add.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByLabel('Bought in')).toHaveValue(/.{36}/);
  await expect(dialog.getByText(/1 Crate = 24 pc/).first()).toBeVisible();
  await shot(page, 'item-dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Cola 300 ml saved.')).toBeVisible();

  // Three crates in: 72 bottles on the shelf.
  await page.goto('/inventory/stock');
  await page
    .getByRole('listitem', { name: 'Line 1' })
    .getByLabel(/^Item/)
    .selectOption({ label: 'Cola 300 ml' });
  const cola = page.getByRole('listitem', { name: 'Cola 300 ml' });
  await expect(cola.getByText('1 Crate = 24 pc')).toBeVisible();
  await cola.getByLabel(/^Quantity/).fill('3');
  await expect(cola.getByText('= 72 pc')).toBeVisible();
  await cola.getByLabel(/^Cost of this line/).fill('1440');
  await shot(page, 'stock-in');
  await page.getByRole('button', { name: 'Receive stock' }).click();
  await expect
    .poll(async () => {
      const { data } = await store<{ data: { sku: string; qtyMilli: number }[] }>(
        'GET',
        '/inventory-items',
      );
      return data.find((i) => i.sku === 'COLA-300')?.qtyMilli;
    })
    .toBe(72_000);

  await page.goto('/inventory/units');
  await expect(page.getByRole('row', { name: /Crate/ })).toContainText('1 Crate = 24 pc');
  await shot(page, 'units');
  await page.context().close();
});
