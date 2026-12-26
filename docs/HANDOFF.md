# Handoff: where the work stands

Branch: `claude/nifty-shannon-ahib6j`. Phases 1–4 are complete: the Core POS,
Stock, Purchase and Accounts, each with its backend, web portal, tests and
screenshots. So is Phase 5 (2026-10-28):
- reservations, loyalty points and membership tiers;
- the report engine with XLSX, CSV and print;
- GSTR-1, GSTR-3B and the VAT register;
- scheduled reports;
- QR self-ordering;
- online orders through the cloud relay;
- the stock value (inventory valuation).

So are the owner's Overview and an iPad/iPhone app. No role reaches a "Coming soon"
screen. Status notes per phase are in `docs/09-implementation-plan.md`.

## What each role has

| Role | Portals and features |
|---|---|
| Admin, Manager | Admin (Overview, menu, floor, customers with loyalty points and tiers, membership tiers, staff, roles, branch with loyalty settings, taxes, charges, coupons, printers, sales channels, online orders, devices, backups, audit log), plus every portal below. Reports: sales, GST returns, scheduled reports, consumption, stock value |
| Captain | Captain: floor (filters, takeaway and delivery, move, merge, cleaning), with **guest QR requests** at the top: accept an order onto the table, decline it, answer a call for a server or the bill. Order pad, **reservations** (book, change, seat and take the order, cancel, no-show; bookings show on the table tiles). Customers (guest list) |
| Cashier | POS: counter, bills, refunds, delivery, cash shift with X/Z. The **Points** tender spends a guest's loyalty points. Captain screens; reports |
| Kitchen | KDS, out-of-stock list |
| Inventory staff | Stock: items, stock in and out, counts, alerts, consumption, stock value (no export). Purchase: vendors, orders, goods received |
| Accountant | Accounts: chart, day book, manual journals, ledgers, expenses, statements (trial balance, P&L, balance sheet, cash flow, GST summary). Purchase: vendor payments and dues. Reports (sales, GST returns, scheduled, consumption, stock value), audit log, Overview |

`sync.manage` (Phase 6 cloud sync) is the only permission with no screen;
nothing shows it.

## Where things are

- **Stock:** `packages/application/src/inventory/` (`InventoryService`,
  `StockLedger`, `InventoryProjector`), routes `apps/server/src/http/routes/inventory.ts`,
  web `apps/web/src/portals/inventory/`.
- **Purchase:** `packages/application/src/purchasing/`, routes `purchasing.ts`,
  web `apps/web/src/portals/purchase/`.
- **Accounts:** `packages/application/src/accounting/` (`AccountingService`,
  `AccountingProjector`, `JournalWriter`), routes `accounting.ts`, web
  `apps/web/src/portals/accounts/`. The test server fails any test in which a
  projector skipped an event.
- **Reservations:** `packages/application/src/floor/reservation-service.ts`,
  routes `reservations.ts`, web `apps/web/src/portals/captain/reservations-page.tsx`.
  Live updates use the `floor.reservations.changed` WebSocket message.
- **Loyalty:** `packages/domain/src/crm/loyalty.ts` (the rules),
  `packages/application/src/crm/loyalty.ts` (`LoyaltyService`, used inside
  billing transactions), migration `0013_loyalty.sql`. Web: Admin → Branch
  (settings), Admin → Customers (balance, history, adjust), and the POS
  payment pad (Points tender).
- **Overview:** `apps/web/src/features/admin/overview/overview-page.tsx`.
- **Reports and GST:** `packages/application/src/reporting/`:
  - `periods.ts`, `workbook.ts`, `sales-workbook.ts`;
  - `gst.ts`;
  - `schedules.ts` (`ReportScheduleService`, run every 15 minutes from `apps/server/src/main.ts`).

  Queries are in `packages/infrastructure/src/reporting/`, including the XLSX writer `xlsx.ts`. Routes are in `reports.ts`; the web pages are in `apps/web/src/portals/reports/` (`sales-page`, `gst-page`, `scheduled-page`).
- **Stock value (inventory valuation):**
  - the query is `SqliteInventoryQueries.valuation`. It works the average cost of a past day out again with `averageCostAfter` (`packages/domain/src/inventory/stock.ts`);
  - the workbook is `packages/application/src/reporting/inventory-workbook.ts`;
  - routes are beside the consumption report in `inventory.ts`;
  - the web page is `apps/web/src/portals/inventory/valuation-page.tsx`, under Stock and under Reports.
- **Custom units** (migration 0024): `InventoryService.createUnit` / `updateUnit`, routes `/units` in `inventory.ts`. Web: `features/inventory/unit-dialog.tsx`, opened from Stock → Units and from "Bought in" on a stock item. A unit that isn't g, kg, ml, l or pc says what it holds wherever a quantity is typed (`Converted` in `stock-controls.tsx`).
- **Membership tiers:** `packages/domain/src/crm/membership.ts` (the rules),
  `packages/application/src/crm/membership.ts`. The member discount is added in
  `BillingService.memberDiscount`. Web: Admin → Membership, and the tier on
  Customers and at the POS.
- **QR self-ordering:** `packages/application/src/ordering/qr-ordering.ts`.
  The accept step is `OrderService.addGuestOrder`. Routes are in `qr.ts`: public `/public/qr/...`, staff `/qr-requests`. Web: `apps/web/src/portals/qr-menu/`, and `features/orders/qr-requests-panel.tsx` on the captain floor.
  - The guest menu (`qr-menu-page.tsx`) is built from `menu-parts.tsx` (dish card, section chips and list, bestseller strip), `dish-sheet.tsx` and `cart.ts` (the order, kept in sessionStorage as ids, priced again from the menu on load).
  - Search is `menu-search.ts`: folded text, a sound key for romanised Indian spellings, and a bounded edit distance, weighted name > translations > sizes > section > description.
  - Bestsellers are the admin's published list; `SqlitePopularDishes` (order lines of the last 30 days) only suggests dishes for it.
- **Guest ratings and bestsellers** (migration 0022): `packages/application/src/crm/ratings.ts` (`GuestRatingService`), `packages/infrastructure/src/crm/sqlite-rating-repository.ts`, routes `ratings.ts`.
  - The guest on an order is `orders.customer_id`: `OrderService.setGuest` (route `POST /orders/{id}/guest`), and `BillingService` uses it when the bill is given no phone (`guestPhoneOf`).
  - Web: `features/orders/guest-phone-dialog.tsx` on the captain pad, `portals/qr-menu/rate-dialog.tsx`, `features/ratings/stars.tsx`, and Admin → Ratings in `features/admin/ratings/`.
- **Online orders:**
  - the relay: `apps/relay`;
  - the protocol: `packages/contracts/src/relay.ts`;
  - the Hub side: `packages/application/src/integrations/relay.ts`, `apps/server/src/relay/` (client and feeds) and routes `integrations.ts`;
  - web: Admin → Online orders.

  Deploying it is in docs/12 ("Online orders").
- **iOS app:** `apps/ios` (SwiftUI WKWebView shell, ADR 0011),
  `.github/workflows/ios.yml`; see `apps/ios/README.md`.
- **Android app:** `apps/android` (Kotlin WebView shell with Bluetooth
  printing, ADR 0012), `.github/workflows/android.yml`; see
  `apps/android/README.md`. Hub side: `device_print_jobs` (migration 0020),
  `PrintService.deviceJobs`/`finishDeviceJob`, routes `/devices/me/print-jobs`.
  Web side: `lib/android-bridge.ts`, `features/devices/device-print-agent.ts`.
- **Menu upload with photos:** Admin → Menu → Upload menu (ADR 0013). Hub:
  `catalog/menu-import.ts` (`MenuImporter.import`), `media/` (MediaService,
  `inspectImage`), `media_assets` (migration 0021), routes `/menu/import`
  and `/media/*`. Web: `lib/xlsx.ts` (read/write .xlsx with fflate),
  `lib/dish-photos.ts` (shrink and re-encode in the browser),
  `features/menu/menu-workbook.ts`, `import-page.tsx` and `photo-field.tsx`.
  E2E: `e2e/tests/07-menu-upload.spec.ts`.
- **Design system (type scale, font, text size):** `packages/ui/src/typography.ts` (`TYPO` tokens; docs/13), `packages/ui/src/styles.css` (Inter with Noto Devanagari/Bengali; the root font size that follows the viewport width, the `data-text-size` step and the `data-guest` opt-out), `apps/web/src/features/theme/` (theme, text size per device, `markGuestPage`), iOS `Sources/AppTypography.swift`, Android `res/values/typography.xml`. The guest menu's layout: `DISH_GRID` and the `@container` card in `apps/web/src/portals/qr-menu/menu-parts.tsx`.
- **Windows/Linux Hub:** `apps/desktop`, `.github/workflows/desktop.yml`.

## Releases

- **Windows and Linux installers:** push a tag `hub-v<version>` (the version
  in `apps/desktop/package.json`), or run **Desktop installers** from the
  Actions tab. The artifacts are `restroos-hub-Windows` and
  `restroos-hub-Linux`.
- **iOS:** every push that changes `apps/ios` builds it; tag `ios-v<version>`
  for a release. The artifact `restroos-ios` holds the unsigned `.ipa` (to
  sideload) and, once the signing secrets are set, a signed one.

- **Android:** every push that changes `apps/android` builds it; tag
  `android-v<version>` for a release. The artifact `restroos-android` holds
  `RestroOS-debug.apk` and the release APK (signed once the keystore secrets
  are set).

## Known gaps (not fixed)

**Stock and accounts**
- Receipts and opening stock are journaled at the rounded unit cost, which is
  out by under 0.5 paise per kg.
- No revaluation is posted for negative stock.
- On first start, the accounting projector journals all history in one go
  (synchronously).
- Migration 0012's copy step works only on empty tables (true everywhere so far).

**Purchase**
- GRNs aren't checked against the PO's quantity or price, so the approval can
  be bypassed.
- `po.create` can cancel or close an approved PO.
- A direct receipt (Stock → Received) credits Cash under `inventory.adjust`.

**Billing, customers and loyalty**
- A credit sale without a phone number has no customer party, so it can't be
  followed on a customer ledger.
- A cancelled bill's reversal is dated on the bill's own day.
- The GST summary reads the current `tax_groups.tax_type`.
- Expense "paid from" also accepts untagged asset accounts.
- Refunds by credit note don't take back earned loyalty points.
- Cancelling a paid bill doesn't undo the visit count.
- Points earned aren't a liability in the books; they post to Sales returns
  only when spent.
- Aggregator settlement isn't posted.

**Ordering and stock consumption**
- Deducting stock at invoice, instead of at KOT, isn't built.

**Data the Hub returns in English**
- These come back in English and the web rebuilds or shows them as they are:
  stock-movement and journal narrations, vendor statement descriptions, and
  ingredient names other than on stock items.
- `/reports/consumption` needs explicit dates.
- A receipt's bill reference isn't stored on its movements.
- A posted count's lines and its total can differ by a paisa.

**Permissions**
- A custom role with `po.create` but neither `inventory.view` nor
  `menu.manage` can't pick items.
- The Accountant role can't search customers in the party ledger.
- Manual journal lines have no party picker, though the contract supports one.
- Vendor payments can't be edited or refunded.

**Reports and GST**
- The GSTR-1 workbook's column headings follow the GST offline tool's template as remembered. Check them against the current template before the first filing.
- GSTR-3B input tax credit is set off head by head, without cross-utilisation. It is marked not allowed when every GST line is at 5%.
- Lines without an HSN code, and charges, count as SAC 996331.
- Table 5 counts purchases from unregistered vendors as intra-state.
- PDF is the browser's print. Scheduled reports aren't emailed: they stay on the Hub and in the copy folder.
- After the Hub was off, scheduled reports catch up with the latest period only.

**Stock value**
- Stock at or below zero is valued at nil, and no revaluation is posted for it. The report shows what that leaves as the cost difference, and the difference from the books.
- A past day's average cost is replayed from receipts in the order they were posted. A movement dated an earlier business day than ones posted before it would be costed in posting order. Nothing posts such movements today.
- The comparison with the books reads the Inventory account only, not accounts kept under it.

**Membership and QR ordering**
- A guest's tier is worked out when it is read, so there is no tier history. Tiers are the same for every branch.
- The member discount comes after a manual discount and a coupon (they stack).
- A table takes QR orders as soon as it has a QR code. There is no menu-only mode and no branch switch; making a new code stops the old one.
- The guest page shows prices before tax. It has no online payment and doesn't show the running bill.
- The order's source (QR) is stored but not in the order contract, so screens don't badge QR orders.

**Online orders (relay)**
- The middleware format is our own documented JSON. A real provider (UrbanPiper, for example) needs a small adapter in front of the relay. It hasn't been tested against a live provider: there is no partner account yet.
- Hubs are added to the relay from the command line. The relay has no admin screen.
- The relay keeps the webhook secret and the middleware key in plain text in its database. Only the Hub's key is hashed.
- The relay needs a reverse proxy for HTTPS.
- One relay link per Hub (the first branch with it on).
- An order the Hub can't enter isn't rejected on the platform: staff key it in or retry it.

**Menu photos**
- Photos no dish uses any more aren't cleaned up (they stay in the database and backups).
- iPhone HEIC photos must be converted to JPEG first (Chrome on Windows/Android can't decode them).
- The aggregator relay's menu push doesn't send photos yet.

**Apps**
- The iOS app is unsigned until an Apple Developer account's secrets are added.
- Scanning a pairing QR with the iPad camera pairs Safari, not the app; type
  the code instead. The same holds for the Android app.
- The Android app is signed with a throwaway debug key until the keystore
  secrets are added, so updates need an uninstall (which unpairs).
- Bluetooth printing from Android is tested with unit tests and an emulator
  smoke test only. The emulator has no Bluetooth, so try a real printer
  before rollout.
- A tablet prints its queued tickets only while the app is open; they
  expire after 10 minutes.

## Waiting on the owner (2026-10-28)

- **Released 3.0.4** (2026-12-25, tag `hub-v3.0.4`), at the owner's request:
  - The KDS has its own compact scale that follows the screen's width (docs/13 §4): 1 column on a phone, 2 on an upright tablet, 4 from about 830 px. The per-device text size still enlarges it.
  - Custom stock units with their conversion (migration 0024): **Stock → Units**, or **Add a unit** beside Bought in. Quantities show what they come to in the base unit. A unit's conversion locks once a purchase order or a goods receipt is written in it.
- **Released 3.0.3** (2026-12-25, tag `hub-v3.0.3`), at the owner's request:
  - A tax group switched off in Admin → Taxes is no longer charged (`BillingService.billInput` drops its components). A bill with no tax lines prints BILL. The QR menu drops its "tax is added" note when no tax is added (`addsTax`).
  - Admin, Manager, Cashier and Captain change or cancel an order without a manager's PIN until it is billed (migration 0023; the owner can take `orders.item_cancel` and `orders.cancel` from a role to bring the PIN back). Some of a sent or served item can be cancelled (`Order.cancelLine` with `part`). The billing counter has **Change items** (the order pad, with Back to billing) and **Cancel order**.
  - Stock: a cancelled share, and now a whole cancelled order, goes back or is booked as wastage. `KotFired` carries the fired quantities, because a line can shrink afterwards.
  - The kitchen's printer gets a cancellation slip (`printKotCancellations`).
- **Released 3.0.2** (2026-11-09, tag `hub-v3.0.2`): the staff screens scale with the device (14 px root on a phone held upright, 16 px from about 800 px; the guest menu opts out), the captain and kitchen portals on the type tokens with the KDS cards a step smaller, icon-only header buttons on narrow and short screens (commit d4af1e1), on top of 3.0.1. The owner asked for it as "Build 3.0.2". The Android app needs no rebuild: it loads the Hub's web app.
- **Released 3.0.1** (2026-11-08, tag `hub-v3.0.1`): the guest menu that fits the phone and its orientation, − n + and Remove under a chosen dish, the type scale with Inter and the per-device text size (commit 9507f8f), on top of 3.0.0. The owner asked for it as "installer 3.0.1". The iOS and Android apps keep 0.2.0; their builds for 9507f8f ran on push.
- **Released 3.0.0** (2026-11-05, tag `hub-v3.0.0`): the owner asked for the next Windows installer to be "version 3.0", so the Hub went from 0.2.0 to 3.0.0. It carries Phase 5, the QR guest menu, guest ratings and the menu-upload fix. The iOS and Android apps keep their own versions (0.2.0); tag them only when the owner asks.
- **Online orders going live.** This needs an aggregator middleware account (UrbanPiper, for example) and a small cloud server for the relay. Then write an adapter from that provider's webhook and API format to `packages/contracts/src/relay.ts`.
- **GSTR-1.** Check the workbook's column headings against the current GST offline tool before the first filing.
- **Hub on an Android tablet.** The owner asked; the answer was not today, since the Hub is Node with a native SQLite library, and Android stops background apps. The options given:
  - Termux, for a demo only;
  - a real Android Hub app (nodejs-mobile, a foreground service, starting on boot), as new work after Phase 5 of about a week or more;
  - a small always-on PC or a Raspberry Pi 4/5 running from source (recommended). The published Linux installer is x64 only.

  Waiting for the owner to choose.

## Working notes for the next session

- CI (`ci.yml`) runs only on `main` and pull requests. Pushes to this branch aren't checked on GitHub, so the local checks below are the gate. The desktop and iOS workflows run on their tags and paths.
- **Text styles:** new or changed web code takes size and weight from `TYPO` (`@restroos/ui`), not from hand-rolled `text-sm font-medium` classes; colour, layout and truncation stay in the caller's classes. The captain and kitchen portals are on the tokens (2026-11-08); the screens not yet moved over are listed in docs/13 §6; move a screen when you touch it. Sizes on a phone come from the root scale (docs/13 §4), so never fix a phone problem with a `max-sm:text-…` pair: if a phone looks wrong, the whole scale is wrong, or the layout is.
- **Locale files:** add keys as text, never by a `JSON.parse`/`JSON.stringify` round trip. The round trip moves integer-like keys, such as the state codes ("19"), to the front of their object. Check for duplicate keys afterwards.
- **Flaky tests:** under full-suite load, a few tests can time out: on the web, device pairing and the recipe section; on the server, the backup import (scrypt) and the first dish-photo test in `menu-images.test.ts` (it decodes a 1280 px PNG). Rerun the file on its own before treating it as a failure. `--continue` on `turbo run test` shows every package's result, not just up to the first failure.
- **Relay tests:** both the relay's own tests and the Hub's `relay.test.ts` run a real relay and WebSocket on 127.0.0.1, on a random port.
- **Migrations:** 0014 to 0019 were added in Phase 5, 0020 to 0024 after it. Every new business table has a no-delete trigger, as in 0004 (`bestsellers` is a configuration list, replaced whole, like `role_permissions`).
- **A new permission** needs a migration that inserts it and grants it to the existing roles that should have it (0022 does this for `feedback.manage`), the code in `packages/domain/src/identity/permissions.ts`, its name under `permissionNames` in each locale, and, for an Admin page, `ADMIN_PERMISSIONS` in `apps/web/src/app/portals.ts`.
- **Rebuilding a table that others point at** (to change a CHECK): rebuild the child tables too, with their new copies pointing at the new parent, and drop the old children before the old parent. 0019 does this for `report_schedules` and `report_files`. Dropping a parent while children still point at it fails at commit, even with `defer_foreign_keys`, because SQLite counts those references when the old parent's rows go and doesn't recount them after the rename.

## Next (docs/08-roadmap.md)

1. **Phase 1.5:** BLE command channel for the Wi-Fi-down mode, and the
   Capacitor Android app.
2. **Phase 5, still to do:** a middleware adapter, once a provider
   account is chosen.
3. **Phase 6:** cloud sync and multi-branch (`sync.manage`); **Phase 7:** AI.

## Checks before every commit

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test
```

```bash
pnpm db:validate
```

```bash
pnpm --filter @restroos/e2e test:e2e
```

The end-to-end run needs `pnpm build` first and Chromium
(`pnpm --filter @restroos/e2e exec playwright install chromium`). On a busy
machine, run the unit tests one package at a time
(`pnpm turbo run test --concurrency=1`).
