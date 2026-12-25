import { expect, test, type Page } from '@playwright/test';
import { apiAs, OWNER, signIn, STAFF, STAFF_PASSWORD } from '../support/restaurant';

interface Table {
  id: string;
  label: string;
  status: string;
}
interface Order {
  id: string;
  orderNo: string;
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test('before the bill: the cashier changes and cancels orders, and GST can be switched off', async ({
  browser,
  request,
}) => {
  const captain = await apiAs(request, STAFF.captain.username, STAFF_PASSWORD);
  const menu = await captain<{ items: { id: string; name: string }[] }>('GET', '/menu');
  const naan = menu.items.find((i) => i.name === 'Butter Naan')!;
  const tables = async () =>
    (await captain<{ areas: { tables: Table[] }[] }>('GET', '/floor')).areas.flatMap(
      (a) => a.tables,
    );
  const free = (await tables()).find((t) => t.status === 'AVAILABLE')!;
  const order = await captain<Order>('POST', '/orders', {
    orderType: 'DINE_IN',
    tableId: free.id,
    covers: 2,
  });
  await captain('POST', `/orders/${order.id}/items`, {
    items: [{ menuItemId: naan.id, quantity: 4 }],
  });
  await captain('POST', `/orders/${order.id}/kots`);

  // Cashier: 4 naan, ₹240 + 5% GST. The guest wants only three.
  const cashier = await (
    await browser.newContext({ viewport: { width: 1366, height: 900 } })
  ).newPage();
  await signIn(cashier, STAFF.cashier.username);
  await cashier.goto(`/pos?order=${order.id}`);
  await expect(cashier.getByText('₹252.00').first()).toBeVisible();
  await shot(cashier, '1-counter');
  await cashier.getByRole('link', { name: 'Change items' }).click();
  await cashier.getByRole('button', { name: 'Cancel Butter Naan' }).click();
  const item = cashier.getByRole('dialog', { name: /Cancel Butter Naan/ });
  for (let i = 0; i < 3; i++) await item.getByRole('button', { name: 'Cancel one less' }).click();
  await item.getByRole('button', { name: 'Guest changed mind' }).click();
  await shot(cashier, '2-cancel-one');
  await item.getByRole('button', { name: 'Cancel item' }).click();
  // No manager's PIN: the line shows what stays and what was cancelled.
  await expect(cashier.getByText('Cancelled: Guest changed mind')).toBeVisible();
  await expect(cashier.getByText('×3')).toBeVisible();
  await shot(cashier, '3-order-pad');
  await cashier.getByRole('link', { name: 'Back to billing' }).click();
  await expect(cashier.getByText('₹189.00').first()).toBeVisible();
  await expect(cashier.getByText('CGST 2.5%')).toBeVisible();

  // Admin: GST 5% off. The same order now bills at its menu price.
  const admin = await (
    await browser.newContext({ viewport: { width: 1366, height: 900 } })
  ).newPage();
  await signIn(admin, OWNER.username, OWNER.password);
  await admin.goto('/admin/taxes');
  const gst = admin.getByRole('listitem').filter({
    has: admin.getByRole('heading', { name: 'GST 5%', exact: true }),
  });
  await gst.getByRole('switch').click();
  await expect(gst.getByText(/Not charged: new bills add no tax/)).toBeVisible();
  await shot(admin, '4-gst-off');
  await cashier.goto(`/pos?order=${order.id}`);
  await expect(cashier.getByText('₹180.00').first()).toBeVisible();
  await expect(cashier.getByText('CGST 2.5%')).toHaveCount(0);
  await shot(cashier, '5-no-gst');
  await gst.getByRole('switch').click();
  await expect(gst.getByText('Charged on bills.')).toBeVisible();

  // The guests leave: the cashier cancels the order and its table is free again.
  await cashier.getByRole('button', { name: 'Cancel order' }).click();
  const whole = cashier.getByRole('dialog', { name: `Cancel order #${order.orderNo}?` });
  await whole.getByRole('button', { name: 'Guest left' }).click();
  await shot(cashier, '6-cancel-order');
  await whole.getByRole('button', { name: 'Cancel order' }).click();
  await expect(cashier.getByText(`Order #${order.orderNo} cancelled.`)).toBeVisible();
  expect((await tables()).find((t) => t.id === free.id)?.status).toBe('AVAILABLE');
  for (const page of [cashier, admin]) await page.context().close();
});
