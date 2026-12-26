# 05 — API Specification

Base URL: `https://<hub>:7443/api/v1` (HTTPS, once the device trusts the Hub CA) or `http://<hub>:7400/api/v1` (first contact and pairing) · JSON · All money in minor units · All IDs UUIDv7.
Full OpenAPI 3.1 will be **generated from Zod contracts** (`packages/contracts`) at build time and served at `/api/docs`. This document is the design-level contract.

## 1. Conventions

| Aspect | Rule |
|---|---|
| Auth | `Authorization: Bearer <access JWT>`; refresh via httpOnly cookie on `/auth/refresh` |
| Branch scope | `X-Branch-Id` header (defaults to the user's only branch) |
| Idempotency | All `POST` commands accept `Idempotency-Key` (UUID). Replays return the stored response. Required for offline-queued captain commands. |
| Concurrency | Mutations of versioned resources send `If-Match: <version>`. A mismatch returns `409 VERSION_CONFLICT` with the current resource. |
| Manager override | `X-Approver-Token` (short-lived JWT from `POST /auth/approve`) |
| Errors | RFC 9457 problem+json: `{ type, title, status, code, detail, errors[] }` |
| Pagination | Cursor: `?limit=50&cursor=<opaque>` → `{ data, nextCursor }` |
| Filtering | `?status=OPEN&from=2026-10-01&to=2026-10-31` |
| Time | Responses include `serverTime`, and clients correct for clock skew |
| Language | `Accept-Language: hi-IN` localises error `title`/`detail` and server-rendered documents (receipts, PDFs). Data fields are never translated in place; translations come in `nameTranslations` |
| Transport | The same JSON contracts travel over HTTPS/WSS (normal) or the BLE fallback channel (§4). Idempotency keys make retries across transports safe |

### Standard error codes
`UNAUTHENTICATED` 401 · `FORBIDDEN` 403 (includes `requiredPermission`) · `NOT_FOUND` 404 · `VERSION_CONFLICT` 409 · `INVALID_STATE_TRANSITION` 409 · `INSUFFICIENT_STOCK` 409 (only when `settings.inventory.block_on_negative`) · `APPROVAL_REQUIRED` 403 · `VALIDATION_FAILED` 422 · `RATE_LIMITED` 429 · `ALREADY_RATED` 409 (a guest rating an order twice).

## 2. Endpoints (Phase 1)

Permission required in brackets.

### Auth
Implemented in Sprint 2. Contracts: `packages/contracts/src/http/auth.ts`.

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/auth/login` | public, 20/min/IP | `{username, password, branchId?}` → session (`accessToken` 15 min, user, branch, branches, roles, permissions) + httpOnly refresh cookie (12 h, path `/api/v1/auth`, SameSite=Strict) |
| POST | `/auth/pin-login` | public, paired device, 20/min/IP | `{userId, pin, branchId?}` → session. Fast user switch |
| GET | `/auth/pin-users` | public, paired device | PIN-pad tiles `{id, fullName, initials}` |
| POST | `/auth/refresh` | cookie | Rotates the refresh token. Body `{branchId?}` switches branch. Replaying an old token ends the whole session (theft signal, audited) |
| POST | `/auth/logout` | cookie | Ends the session immediately, including its access token |
| GET | `/auth/me` | token | Current user, branch, roles, permissions |
| POST | `/auth/change-password` | token | `{currentPassword, newPassword}`. Keeps this session, ends the others |
| POST | `/auth/approve` | token, paired device, 20/min/IP | Manager `{userId, pin, permission}` → `approverToken` valid 60 s, **once**, for that permission and branch. Send as `X-Approver-Token` when retrying the request that returned `APPROVAL_REQUIRED` |

Security behaviour:
- **Lockout:** 5 failed passwords or PINs lock the account for 15 minutes. A wrong password and an unknown user get the same response, after the same delay.
- **Permission checks:** permissions are re-read on every request, so role changes and deactivations apply immediately.
- **PIN only on paired devices:** PIN routes answer `403 DEVICE_NOT_PAIRED` unless the request comes from a paired device or from the Hub PC itself (localhost). A 4-digit PIN is fine on a registered tablet, not from any browser on the Wi-Fi.
- **Sign-in bookkeeping:** failure counts and last login don't change the user's edit `version`, so an admin editing a user never gets a conflict just because they signed in.

### Setup
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/setup/status` | public | `{needsSetup, states[]}`. Only states in enabled rollout waves are listed |
| POST | `/setup` | public + setup code, 10/min/IP | Creates the organisation, branch, 7 roles, admin, GST groups (5/18/0%), liquor VAT group if enabled, invoice series, backup key. The setup code is printed by the Hub; 5 wrong codes roll it |

### Users & roles [`users.manage`, `roles.manage`]
`GET/POST /users` · `GET/PATCH /users/{id}` · `POST /users/{id}/deactivate` · `POST /users/{id}/reset-pin` · `GET/POST /roles` · `PUT /roles/{id}/permissions` · `GET /permissions`

### Settings [`settings.manage`]
`GET/PATCH /settings` · `GET/POST/PATCH /tax-groups` · `GET/POST/PATCH /charge-rules` · `GET/POST/PATCH /printers` · `POST /printers/{id}/test` · `GET/POST/PATCH /sales-channels`

A tax group with `isActive: false` is not charged: bills and previews from then on carry no tax for its dishes and charges (also when it is the default group), and a bill with no tax lines prints as BILL instead of TAX INVOICE. Bills already made keep theirs.

### Devices & discovery
Implemented in Sprint 3. Contracts: `packages/contracts/src/http/devices.ts`.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/hub/info` | public | `{name, version, needsSetup, urls:{http[], https[]}, caFingerprint, mdnsHost}` |
| GET | `/hub/ca.crt` | public | The Hub's local CA (PEM) for the device to trust |
| POST | `/devices/pairing-codes` | `settings.manage` | `{name, kind}` → `{code, expiresAt, pairUrl, caFingerprint}`. 8 characters, single use, 10 min. The QR encodes `pairUrl` (`http://<lan-ip>:7400/pair?code=…`) |
| POST | `/devices/pair` | public, 10/min/IP | `{code, fingerprint, platform?}` → `{device, deviceToken}` + httpOnly cookie `restro_dt` (path `/`, so the WebSocket upgrade carries it too). Native shells send the token as `X-Device-Token`. The same browser fingerprint re-pairs in place |
| GET | `/devices/me` | public | The calling device, or `403 DEVICE_NOT_PAIRED` |
| GET/PATCH | `/devices`, `/devices/{id}` | `settings.manage` | Registry. `isActive:false` unpairs at once; re-activating needs a new code (`DEVICE_MUST_REPAIR`) |
| GET/POST/PATCH | `/peripherals` | `settings.manage` | Scanners, scales, cash drawers, pagers, customer displays, on the Hub or on a device |

The paired device's id is recorded on audit rows and refresh tokens.

### Floor
Implemented in Sprint 3 (live order summaries arrive with orders in Sprint 4). Contracts: `packages/contracts/src/http/floor.ts`.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/floor` | `tables.view` or `floor.manage` | Areas + tables + status. The QR token is never returned, only `hasQr`. `nextReservation` is the table's next booking from 30 minutes ago to 12 hours ahead |
| POST/PATCH | `/floor-areas`, `/tables` | `floor.manage` | Layout editor. Positions are cells on a 48 × 32 grid |
| PUT | `/floor/layout` | `floor.manage` | `{tables:[{id, posX, posY, version}]}`: drag-and-drop save, all moves or none |
| POST | `/tables/{id}/status` | `tables.update_status` | `{status: CLEANING\|AVAILABLE\|RESERVED\|BLOCKED, version}`. Allowed manual moves: AVAILABLE→RESERVED/CLEANING/BLOCKED, RESERVED→AVAILABLE/BLOCKED, CLEANING→AVAILABLE, BLOCKED→AVAILABLE. OCCUPIED/BILLING come from orders |
| GET/POST | `/tables/{id}/qr` | `floor.manage` | `{url, label}`. POST creates or replaces the QR (the old printout stops working) |
| POST | `/tables/{id}/transfer` | `orders.transfer_table` | `{targetTableId, mode: MOVE\|MERGE}` |

### Reservations
Contracts: `packages/contracts/src/http/reservations.ts`.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/reservations?from=&to=` | `reservations.manage` or `tables.view` | Every status, in time order. ISO instants; without them, 3 hours ago to 30 days ahead; at most 62 days |
| POST | `/reservations` | `reservations.manage` | `{guestName, guestPhone?, partySize, reservedFor, tableId?, notes?}`. A phone number finds or adds the customer. `422 VALIDATION_FAILED` more than 30 minutes in the past; `409 TABLE_ALREADY_RESERVED` when another booking holds the table within 2 hours |
| PATCH | `/reservations/{id}` | `reservations.manage` | Same fields + `version`; BOOKED only |
| POST | `/reservations/{id}/seat`, `/cancel`, `/no-show` | `reservations.manage` | `{version}`: SEATED, CANCELLED or NO_SHOW. Only a BOOKED reservation can move (`409 INVALID_STATE_TRANSITION`). Seating doesn't open the order; the captain does (`POST /orders`) |

### Menu
| Method | Path | Perm |
|---|---|---|
| GET | `/menu` | any authenticated. Active menu snapshot `{version, categories, items, addonGroups, kitchenStations}`; `ETag` = version, `If-None-Match` → 304 |
| GET | `/menu/search?q=biry&category=&sku=` | any (Sprint 4, if client-side search is too slow) |
| GET/POST/PATCH | `/kitchen-stations`, `/categories`, `/addon-groups`, `/menu-items` | `menu.manage`. Variants and add-ons are sent as the full list on the item / group: entries left out are retired |
| GET | `/menu-items?includeInactive=` | `menu.manage` or `menu.toggle_availability` |
| POST | `/menu-items/{id}/availability` | `menu.toggle_availability`. `{isAvailable}`: branch-level "86" |
| POST | `/menu/import` | `menu.manage`. `{csv}` or `{rows}` (cells, header first: the web app reads Excel into this), plus `dryRun` (default true), `images` (`{fileName: mediaId}`, photos uploaded first) and `retireMissing`. Columns `sku, name, category, price`, plus optional `food_type, tax_group, kitchen_station`, `variants` (`Half:220 \| Full:320`), `addon_groups, image, short_name, name_hi, name_bn, description, description_hi, description_bn, hsn_sac, prep_time_min, active`. Headers match in any case, and a space counts as `_`. An empty optional cell keeps the item's value; `-` clears it. That includes `food_type` and `active`: a short sheet of prices leaves each dish veg or non-veg, and on or off the menu, as it was (a new dish is veg and on the menu). `image` names an uploaded file (or a media id); empty matches a photo named after the SKU. Matched by SKU, and every row is checked first: nothing is written if any row fails. The reply has counts (`created, updated, unchanged`), `items` (per row: `action` create/update/unchanged and `image` set/keep/remove/none), `retired`, `errors` and `warnings`. Unchanged rows aren't rewritten |
| POST | `/media/images` | `menu.manage`. `{image, thumbnail}` base64 → `201 {id, width, height}`. The web app shrinks photos first (1280 px, 320 px square thumbnail, WebP). The type is checked from the bytes (PNG/JPEG/WebP), at most 1.5 MB and 4096 px (thumbnail 200 KB, 1024 px): `422 IMAGE_INVALID`, `413 IMAGE_TOO_LARGE`. `id` is the SHA-256 of the image, so an upload of the same photo returns the same id |
| GET | `/media/{id}`, `/media/{id}/thumb` | Public (the QR menu shows them to guests). `Cache-Control: public, max-age=31536000, immutable`, `ETag`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`. Menu items carry `imageId` (null = no photo); POST/PATCH `/menu-items` take `imageId` (`422 IMAGE_NOT_FOUND` if it isn't uploaded) |

Implemented in Sprint 3. Contracts: `packages/contracts/src/http/catalog.ts`.

### Orders (Captain + POS)
Implemented in Sprint 4; aggregator entry in Sprint 5. Contracts: `packages/contracts/src/http/ordering.ts`.

| Method | Path | Perm | Body / Notes |
|---|---|---|---|
| POST | `/orders` | `orders.create` | `{orderType: DINE_IN\|TAKEAWAY\|DELIVERY, tableId?, covers?, notes?}` → Order. Dine-in needs a free or reserved table (`409 TABLE_NOT_FREE`) and sets it OCCUPIED. Takeaway/delivery get a `tokenNo`. `orderNo` and `tokenNo` restart each business day |
| POST | `/orders/aggregator` | `orders.create` | Manual Swiggy/Zomato entry `{salesChannelId, externalOrderId, externalOtp?, items[]}` → `{order, kots}`: a DELIVERY order with a token, priced with the channel's markup and fired at once. A repeated `(channel, externalOrderId)` → `409 DUPLICATE_EXTERNAL_ORDER`. Its bill has no GST when the channel's `gstPaidByOperator` is set (CGST Act s.9(5)). Liquor (an item whose tax group is VAT or bills on the LIQ series) is refused, here and when items are added later: `422 LIQUOR_NOT_FOR_DELIVERY` |
| GET/POST/PATCH | `/sales-channels` | read: `settings.manage`, `orders.create` or `billing.create`; write: `settings.manage` | `{code, name, kind: AGGREGATOR\|OWN_ONLINE, commissionBp, priceMarkupBp, gstPaidByOperator, isActive}`. The DIRECT channel is made at setup |
| GET | `/orders?status=OPEN` | `tables.view`, `billing.create` or `kds.view` | Summaries: subtotal, item / pending / ready counts, table, captain |
| GET | `/orders/{id}` | same | Order + items (name, price and tax group frozen at order time) + KOT summaries |
| PATCH | `/orders/{id}` | `orders.update` | `{version, covers?, notes?}` |
| POST | `/orders/{id}/guest` | `orders.update` | `{version, phone: IndianMobile \| null, name?}`: the guest on the order, found by phone or added as a customer; `null` takes them off. Open or billed orders only. The order then shows `guest: {name, phoneLast4}` (never the whole number). The bill uses this guest when it is given no phone, and a phone given only at the bill puts the guest on the order. The audit row holds the customer id, not the phone |
| POST | `/orders/{id}/items` | `orders.create` | `{items:[{menuItemId, variantId?, quantity, addons:[{addonId, quantity}], specialNote?, course?}]}`. Items are PENDING until fired. A size is required when the item has variants; add-ons must belong to the item's groups and respect min/max; 86'd or retired items → `409 ITEM_UNAVAILABLE` |
| PATCH | `/orders/{id}/items/{itemId}` | `orders.update` | `{version, quantity?, specialNote?, course?}`, only while PENDING (`409 ITEM_ALREADY_SENT`) |
| POST | `/orders/{id}/kots` | `orders.fire_kot` | Fires every PENDING item, one KOT per kitchen station (`409 NOTHING_TO_FIRE`). Target time = fired + the slowest item's prep time (15 min default). Send an `Idempotency-Key` |
| POST | `/orders/{id}/items/{itemId}/cancel` | `orders.update`; `orders.item_cancel` or a manager's approval once the kitchen has it | `{version, reason?, isWastage, quantity?}`, until the order is billed (`409 ORDER_NOT_OPEN`). A PENDING item is just removed. A sent or served item needs a reason; without the permission → `403 APPROVAL_REQUIRED` (`permission: orders.item_cancel`), retry with `X-Approver-Token`. `quantity` cancels only some of a sent item: the rest stays, and the cancelled part becomes a CANCELLED item of its own on the same KOT. The item is struck through on its KOT; a KOT left empty is cancelled. The station's printer gets a cancellation slip. Its ingredients go back into stock, or are booked as wastage with `isWastage` |
| POST | `/orders/{id}/cancel` | `orders.update`; `orders.cancel` or approval once anything was sent | `{version, reason, isWastage}`, until the order is billed (`409 ORDER_NOT_OPEN`). Cancels every item (stock comes back, or is wastage) and open KOTs, prints a cancellation slip per KOT, and frees the table. Admin, Manager, Cashier and Captain hold `orders.item_cancel` and `orders.cancel` by default |
| POST | `/tables/{id}/transfer` | `orders.transfer_table` | `{targetTableId, mode: MOVE\|MERGE}`. MOVE needs a free target; MERGE moves every item and KOT into the target table's open order (covers add up) and closes this one as merged |

Idempotency-Key works on POST and PATCH. Refusals the client fixes by retrying the same request (401, 403, 429) are not stored, so an approval retry can reuse the key.

### Kitchen (KDS)
Implemented in Sprint 4. Contracts: `packages/contracts/src/http/kitchen.ts`.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/kitchen/kots?station=` | `kds.view` | Active board: NEW, ACCEPTED, COOKING, READY, oldest first, with items, add-ons, notes, table/token, captain, chef |
| POST | `/kitchen/kots/{id}/status` | `kds.update_status`; captains (`orders.update`) only `SERVED` | `{to: ACCEPTED\|COOKING\|READY\|SERVED, version}`. Forward only; steps may be skipped. Items follow (COOKING → PREPARING, READY, SERVED). Every change is written to `kot_status_events` |
| POST | `/kitchen/kots/{id}/items/{itemId}/ready` | `kds.update_status` | Item-level bump; the last live item makes the KOT READY |
| POST | `/kitchen/kots/{id}/assign` | `kds.assign_chef` | `{chefId \| null, version}`; the chef must hold `kds.update_status` in the branch |
| GET | `/kitchen/chefs` | `kds.view` | Who can be assigned |
| GET | `/kitchen/metrics` | `kds.view` | Today: pending, delayed, completed, average fired→ready seconds, per chef |
| GET | `/tokens` | public | Token display: `{businessDate, preparing[], ready[]}` for takeaway/delivery tokens |
| POST | `/kitchen/kots/{id}/reprint` | `kds.view` or `orders.fire_kot` | `{printerId?}` → print outcomes, one per KOT printer for the station; the slip says DUPLICATE. `409 NO_PRINTER` when none is set up |

### Billing (POS)
Implemented in Sprint 5 (printing in 5B). Contracts: `packages/contracts/src/http/billing.ts`. Tax engine: `packages/domain/src/billing/tax-engine.ts`.

| Method | Path | Perm | Notes |
|---|---|---|---|
| POST | `/orders/{id}/bill-preview` | `billing.create` | Body as below. Computes the bill(s) without saving: lines, discounts, charges, CGST/SGST (or VAT) per rate, round-off, total |
| POST | `/orders/{id}/invoice` | `billing.create` (+ approvals below) | `{discount?:{kind: PERCENT\|FIXED, value, reason?}, couponCode?, complimentary?:{reason}, removeChargeRuleIds?, customer?:{name?, taxId?}}` → **one or two** invoices (a separate `LIQ` invoice when the branch bills liquor separately). Every item must have been sent (`409 ORDER_HAS_UNSENT_ITEMS`). Order → BILLED, table → BILLING. A discount above the branch limit (`discountLimitBp`, default 10%) needs `billing.discount_override`, complimentary needs `billing.complimentary`, otherwise `403 APPROVAL_REQUIRED` with the permission; `422 COUPON_INVALID` |
| GET | `/orders/{id}/invoices` | `billing.create` | The order's tax invoices (not credit notes) |
| GET | `/invoices/{id}/credit-notes` | `billing.create` | Credit notes issued against the invoice, on any business day |
| GET | `/invoices?date=&status=` | `billing.create` | Summaries; today's business date by default |
| GET | `/invoices/{id}` | `billing.create` | Lines, taxes, discounts, charges, payments |
| POST | `/invoices/{id}/payments` | `billing.collect_payment` | `{payments:[{method: CASH\|CARD\|UPI\|WALLET\|CREDIT\|AGGREGATOR, amount, tendered?, reference?, cardLast4?, terminalLabel?}]}`. Card/UPI are taken on the standalone terminal and the approval code / RRN keyed in. Split payment = several entries (`409 OVERPAYMENT` beyond the balance). Cash needs an open shift on this counter (`409 SHIFT_NOT_OPEN`). CREDIT needs `billing.credit_sale` and a customer name. All of an order's invoices settled → order PAID, table CLEANING |
| POST | `/invoices/{id}/cancel` | `billing.cancel` or approval | `{version, reason}`. Cancels the bill and its INV/LIQ sibling; the number stays used. Payments taken in the current shift are reversed; older ones need a refund. The order reopens |
| POST | `/invoices/{id}/refunds` | `billing.refund` or approval | `{lines?:[{invoiceLineId, quantity}] \| amount?, method, reference?, reason}` → `{creditNote, invoice}`. The credit note (`CN` series) reverses tax in proportion; refunding everything left also returns charges and round-off. Paid out at once as a negative payment |
| POST | `/invoices/{id}/print` | `billing.create`; a reprint needs `billing.reprint` or approval | `{printerId?}` → `{printerId, mode: TEXT\|RASTER, bytes}`. The first print is the original, later ones say DUPLICATE. `409 NO_PRINTER`, `503 PRINTER_OFFLINE` |
| GET | `/invoices/{id}/receipt` | `billing.create` | The receipt as a `PrintDocument`, for an on-screen preview or browser printing when no printer answers |
| POST | `/cash-shifts/{id}/print` | `cash.shift_manage` | X or Z report on the REPORT (else BILL) printer |
| POST | `/cash-shifts` | `cash.shift_manage` | `{openingFloat}`; one open shift per paired device (or per user on an unpaired browser), `409 SHIFT_ALREADY_OPEN` |
| GET | `/cash-shifts/current`, `/cash-shifts/{id}` | `cash.shift_manage` | X report while open, Z report once closed: expected cash, sales, refunds, per-method and per-terminal tenders |
| POST | `/cash-shifts/{id}/close` | `cash.shift_manage` | `{version, countedCash, denominations?, tenders:[{method, terminalLabel, reportedAmount}], notes?}` → Z report with variances (stored in `shift_tender_counts`) |
| GET/POST/PATCH | `/coupons` | `settings.manage` | `{code, kind: PERCENT\|FIXED, value, maxDiscount?, minBill, validFrom?, validTo?, usageLimit?}` |

Invoice numbers are gapless per branch, series and financial year (`KOL1/2026-27/000123`, `KOL1/LIQ/…`, `KOL1/CN/…`), taken from `document_sequences` inside the invoice's transaction. Restaurant service is supplied where the restaurant is, so bills always carry CGST + SGST (IGST is supported by the engine). Tax is per line with banker's rounding, bill discounts are spread over lines before tax, and the total is rounded to the branch's cash rounding (`roundOff`).

### Printing
Implemented in Sprint 5B. Contracts: `packages/contracts/src/http/printing.ts`; templates in `packages/application/src/printing/templates.ts`.

Slips are built as a `PrintDocument` (text, rows, rules, QR, cut) and sent as ESC/POS: **text mode** for English, **raster mode** (an image drawn by Chromium with the Noto fonts) when the receipt languages include Hindi or Bengali. The printer is chosen by purpose (BILL, KOT per kitchen station, REPORT), over TCP 9100, a device file or the OS spooler (`lp`). Fired KOTs print at their station's printer automatically. A Bluetooth printer (`BLUETOOTH` or `BLE`) with a `deviceId` is printed by that tablet's Android app (ADR 0012): the Hub queues the bytes and answers `queuedOnDevice: true`. The tablet fetches them with `GET /devices/me/print-jobs` (the device cookie or `x-device-token`, no session) and reports `POST /devices/me/print-jobs/{id}/result` `{ ok, error? }` → 204. Jobs expire after 10 minutes. A BLE printer with no device is `409 PRINTER_ON_DEVICE`. `POST /printers/{id}/test` prints a test page.

### Customers
Implemented in Sprint 5B (WP 5.6). Contracts: `packages/contracts/src/http/customers.ts`.

`GET /customers?q=` (phone or name) [`customers.view`, `customers.manage` or `billing.create`] · `GET /customers/{id}` (visits, lifetime value, recent bills) · `POST /customers` · `PATCH /customers/{id}` [`customers.manage`]. Indian mobile numbers are stored as `+91XXXXXXXXXX`. Giving `customer.phone` on a bill finds or creates the customer; a visit and the amount are added when the order is paid, and a refund lowers the lifetime value. Loyalty points: `GET /customers/{id}/loyalty` (balance, the latest 100 entries, the branch's program) [same as viewing] · `POST /customers/{id}/loyalty` `{points (signed), note}` [`loyalty.adjust`]; the balance can't go below zero (`409 LOYALTY_INSUFFICIENT`). With points on (Admin → Branch: `loyaltyEnabled`, `loyaltyEarnPer100`, `loyaltyPointValue` in paise, `loyaltyMinRedeem`), a guest on the bill earns points per whole ₹100 paid (not counting points or an aggregator) when the order is paid, and spends them with the `LOYALTY` payment method: whole points, at least the minimum, within the balance (`409 LOYALTY_INSUFFICIENT`, `409 LOYALTY_DISABLED`). Cancelling the bill in the same shift gives the spent points back and takes the earned ones away. Refunds by credit note don't change points. Points are posted as Sales returns when spent.

Membership tiers (Phase 5):
- `GET /membership-tiers` [same as viewing] lists every tier, lowest first.
- `POST /membership-tiers` and `PATCH /membership-tiers/{id}` take `{name, minSpend (paise), minVisits, pointsMultiplierBp (10000 = 1×), discountBp}`, plus `isActive` and `version` when editing [`settings.manage`: tiers carry discounts, so they are set up like coupons]. A name that's already used gives `409 DUPLICATE_NAME`.
- A guest's `tier` is worked out each time it's read: the highest active tier whose lifetime spend and visits they have reached. Changing a tier moves guests at once.
- `membershipTierId` on `POST` or `PATCH /customers` pins a tier by hand; `null` lets it follow spend and visits again. This needs `loyalty.adjust` (`403` without it). An unknown or inactive tier gives `422 VALIDATION_FAILED`.
- The customer detail also gives `nextTier` `{name, spendNeeded, visitsNeeded}`.
- Benefits: points earned are multiplied by the tier's multiplier, from the bill that reaches the tier. A bill with a known guest on it gets the tier's discount by itself, as an `invoice_discounts` row of kind `LOYALTY` whose reason is the tier's name. The discount is applied after any manual discount and coupon. It needs no approval, and is not given on complimentary bills or aggregator orders.

### Reports
Implemented in Sprint 5B (WP 5.7) and Phase 5 (the report engine and GST returns). Contracts: `packages/contracts/src/http/reports.ts`, `gst.ts`.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/reports/day-end?date=` | `reports.sales` | One business day (today by default): orders and covers by type; sales (gross, discounts, charges, taxable, tax, round-off, total, net of credit notes, average bill); tax per code and rate; liquor bills and VAT; payments per method; refunds; cancelled bills, items voided after the KOT, wastage; discounts by kind; per sales channel orders, sales, commission (on the food value) and net revenue; cash shifts with expected/counted/variance; top items; bills per hour; KOT count, average cook time, late KOTs |
| POST | `/reports/day-end/print?date=` | `reports.sales` | The day-end slip on the REPORT (else BILL) printer |
| GET | `/reports/day-end.csv?date=` | `reports.export` | The same as one CSV of labelled sections |
| GET | `/reports/sales-register.csv?from=&to=` | `reports.export` | Every invoice and credit note in the range (up to 366 days) with CGST, SGST, IGST, VAT per row; credit notes negative. For the accountant's GSTR-1 and VAT returns |
| GET | `/reports/dashboard` | `reports.sales` or `dashboard.view` (Admin → Overview) | Net sales, bills, covers and average bill for today, the month and the financial year (from 1 April); the last 14 days; today's payment mix; the month's top items; kitchen pending/late/average; open orders and tables |
| GET | `/reports/sales?from=&to=&groupBy=day\|week\|month\|year` | `reports.sales` | The report engine: any range of business dates, up to 1,830 days. Gives the totals and one row per period. Weeks start on Monday and years are financial years from 1 April; periods are clipped to the range. Each row has bills, orders, guests, gross, discounts, charges, taxable, tax, round-off, total, credit notes, net and average bill. Over the whole range it also gives: order types; sales channels (with commission and net revenue); payments; categories; every item sold (up to 1,000); sales by hour (branch time) and by weekday; staff (orders taken as captain and their sales, bills made as cashier); discounts by kind; taxes by code and rate |
| GET | `/reports/sales.xlsx`, `/reports/sales.csv` (same query) | `reports.export` | The sales report as a workbook (Summary, By period, Order types, Channels, Payments, Categories, Items, Hours, Weekdays, Staff, Discounts, Taxes) or as one CSV of those sections |
| GET | `/reports/sales-register.xlsx?from=&to=` | `reports.export` | The sales register as a workbook |
| GET | `/reports/gstr1?from=&to=` | `reports.financial` | GSTR-1 for up to 366 days, by table:<br>• B2B (4A): by invoice and rate.<br>• B2CL (5): inter-state B2C bills above ₹1,00,000.<br>• B2CS (7): by place of supply and rate, net of B2C credit notes.<br>• CDNR and CDNUR (9B): credit notes.<br>• Table 8: nil-rated, exempt and non-GST supplies; liquor is non-GST.<br>• HSN summary (12): split B2B and B2C, net of credit notes. Lines without a code, and charges, count as SAC 996331; services use UQC NA.<br>• Documents issued (13): per series, with cancelled ones counted.<br>• Table 14: supplies through e-commerce operators who pay the GST under section 9(5), by the channel's `operatorGstin` |
| GET | `/reports/gstr1.xlsx`, `/reports/gstr1.csv`, `/reports/gstr1/{section}.csv` | `reports.financial` | GSTR-1 in three forms:<br>• `.xlsx`: a workbook laid out like the sheets of the GST offline tool (b2b, b2cl, b2cs, cdnr, cdnur, exemp, hsn(b2b), hsn(b2c), docs, eco). Dates are dd-Mon-yyyy and places look like "19-West Bengal".<br>• `.csv`: the whole return as one CSV.<br>• `/{section}.csv`: one section's CSV, for import. `404` for an unknown section |
| GET | `/reports/gstr3b?from=&to=` (+ `.xlsx`, `.csv`) | `reports.financial` | GSTR-3B by table:<br>• 3.1 (a) to (e).<br>• 3.1.1 (ii): supplies through operators under section 9(5).<br>• 3.2: inter-state supplies to unregistered persons.<br>• 4: input tax credit, from the books' input tax accounts. `allowed: false` when every GST line is at 5% (restaurant service without input tax credit).<br>• 5: purchases from unregistered vendors.<br>• 6.1: output tax less the input tax credit that can be used, head by head, without cross-utilisation |
| GET | `/reports/vat-register?from=&to=` (+ `.xlsx`, `.csv`) | `reports.financial` | The liquor VAT sales register: bill by bill (credit notes negative) and by VAT rate, with surcharge |
| GET | `/report-schedules` | `reports.export` | Scheduled reports (Phase 5), only those the caller may read. Each one is `{report: SALES|SALES_REGISTER|DAY_END|GSTR1|GSTR3B|VAT_REGISTER|INVENTORY_VALUATION, frequency: DAILY|WEEKLY|MONTHLY, format: XLSX|CSV, isActive, lastPeriodTo, lastRunAt, lastError}` |
| POST | `/report-schedules` `{report, frequency, format}` | `reports.export` | The day-end report is `DAILY` and `CSV` only (`422` otherwise). GSTR-1, GSTR-3B and the VAT register also need `reports.financial`, the stock value (`INVENTORY_VALUATION`, files `stock-value-…`) `reports.inventory` (`403`). Every 15 minutes the Hub makes a file for each active schedule's last whole period that has none yet: the business day before, Monday to Sunday, or the calendar month. A Hub that was off catches up with the latest period only. Files are kept for 400 days |
| PATCH | `/report-schedules/{id}` `{frequency?, format?, isActive?, version}` | `reports.export` | A new frequency starts again from the last whole period |
| POST | `/report-schedules/{id}/run` | `reports.export` | "Make now": makes the last whole period's file (again, if it was made already) and returns it |
| GET | `/report-files`, `/report-files/{id}/download` | `reports.export` | The newest 200 files (no paths on the Hub), and one file to download. With `RESTRO_REPORTS_COPY_DIR` set, each file is also copied to that folder |

CSV files start with a byte-order mark and use CRLF so Excel shows Hindi and Bengali text. Amounts are rupees with two decimals. Text that a spreadsheet would run as a formula is prefixed with `'`.

The Hub writes XLSX files itself (`packages/infrastructure/src/reporting/xlsx.ts`), with no dependency. Numbers are stored as numbers, the header and totals are bold, and the header row is frozen.

PDF comes from the browser: print and choose "Save as PDF". This keeps Hindi and Bengali text correct.

### Public QR ordering (no auth, rate-limited)
Implemented in Phase 5. Contracts: `packages/contracts/src/http/qr.ts`. A table takes QR orders once Admin → Floor has made its QR code; making a new one stops the old code working. Guests never change an order themselves: a captain accepts each request onto the table's order, or declines it.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/public/qr/{token}/menu` | none (60 a minute per address) | The branch and table, active categories, items (price, whether tax is included, sizes, add-on groups, available or not) and add-on groups. No SKUs, stations or costs. `popularItemIds`: the bestsellers an admin published (Admin → Ratings), in their order, that are on this menu; the guest menu marks them. `ratings`: `[{menuItemId, average, count}]` from the dish ratings an admin counted (average to one decimal). `404` for a code not in use |
| POST | `/public/qr/{token}/requests` | none | `{kind: ORDER|WAITER|BILL, items?, covers?, guestName?, note?, clientKey?}` → `201`, `PENDING`. Each item is `{menuItemId, variantId?, quantity 1–20, addons, note?}`, up to 30. Items are checked against the menu, so an unavailable dish gives `409 ITEM_UNAVAILABLE`. The same `clientKey` returns the first request, so a retry is not a second order. A table with 5 requests waiting gets `429 QR_TOO_MANY_REQUESTS` |
| GET | `/public/qr/{token}/requests/{id}` | none | The guest's view: status (`PENDING`, `ACCEPTED`, `REJECTED` with the reason, `DONE`) and the items |
| POST | `/public/qr/{token}/ratings/lookup` | none (10 per 10 minutes per address) | `{phone}` (an Indian mobile) → `{orders}`: the branch's orders of today's business day that carry this guest (not cancelled), newest first, each with `orderNo`, `tableLabel`, `openedAt`, the captain's first name, its dishes (each once, not cancelled lines; name, translations, photo) and `rated`. The phone goes in the body, not the URL, so it isn't logged |
| POST | `/public/qr/{token}/ratings` | none (20 per 10 minutes per address) | `{orderId, phone, captainStars?: 1–5, comment?, dishes: [{menuItemId, stars 1–5, comment?}]}`, at least one rating → `201 {id}`. The order must be today's and carry the phone (`404` otherwise); dishes must be on it (`422`); once per order (`409 ALREADY_RATED`) |
| GET | `/qr-requests` | `orders.create`, `orders.update` or `tables.view` | Waiting requests, oldest first, with the table's label |
| POST | `/qr-requests/{id}/accept` `{fire = true}` | `orders.create` or `orders.update` | Puts the items onto the table's open order, or a new dine-in order with source `QR` and the guest's covers. Sends them to the kitchen unless `fire: false`. Prices come from the menu now. Returns `{order, kots}` like `POST /orders/aggregator`. Answered already: `409 QR_REQUEST_HANDLED` |
| POST | `/qr-requests/{id}/reject` `{reason}` | same | Declines an order; the guest sees the reason |
| POST | `/qr-requests/{id}/done` | same | Answers a call for a server or the bill |

Every change sends `floor.qr_requests.changed` to the `floor` topic. Captains see waiting requests at the top of their floor.

### Guest ratings and bestsellers
Contracts: `packages/contracts/src/http/ratings.ts`. The guest's side is in the table above; the captain's is `POST /orders/{id}/guest`. Admin → Ratings needs `feedback.manage` (Admin and Manager have it).

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/ratings?from=&to=&status=` | `feedback.manage` | Ratings made on those business days, newest first (at most 500): the order, table, guest name and last four phone digits, captain and stars, comment, and each dish's stars, comment and status. `status` (`PENDING`, `COUNTED`, `EXCLUDED`, default `ALL`) keeps ratings with a dish in that state |
| POST | `/ratings/dishes/review` | `feedback.manage` | `{ids (1–200), status}` → `{updated}`. `COUNTED` makes the rating part of the dish's stars on the guest menu; `EXCLUDED` keeps it out; `PENDING` puts it back to decide. Each change is audited |
| GET | `/ratings/summary?from=&to=` | `feedback.manage` | Per captain: ratings and average stars. Per dish: counted (with their average), waiting and left-out ratings |
| GET | `/bestsellers` | `feedback.manage` | `items`: the list in order, each `published` or not, with its counted stars. `suggestions`: dishes on the menu ordered most in the last 30 days that aren't on the list, with `rank` |
| PUT | `/bestsellers` | `feedback.manage` | `{items: [{menuItemId, published}]}`, at most 12, each dish once: replaces the list (audited). The published ones are the guest menu's `popularItemIds` |

### Online orders (cloud relay, Phase 5)
Contracts: `packages/contracts/src/http/integrations.ts` (the Hub's API) and `packages/contracts/src/relay.ts` (the relay protocol). The relay is `apps/relay`; ADR 0007 has the design.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/integrations/relay` | `settings.manage` | `{link (relayUrl, hubId, keySet, isEnabled, version) or null, status (OFF, CONNECTING, CONNECTED, DISCONNECTED; lastConnectedAt, lastError), counts (pendingOut, failedIn), recent}`. `recent` is the latest 50 messages |
| PUT | `/integrations/relay` | `settings.manage` | `{relayUrl, hubId, hubKey?, isEnabled, version?}`. The key is needed the first time; leave it out later to keep it. Reconnects at once |
| POST | `/integrations/relay/menu` | `settings.manage` | Queues the whole menu (`202`). It also goes by itself 5 s after any menu change |
| POST | `/integrations/relay/messages/{id}/retry` | `settings.manage` | Tries a `FAILED` online order again, once staff have fixed the cause (a missing channel, a dish off the menu) |

How it works:
- The Hub connects out to `<relay>/hub?hub=<hubId>` with `Authorization: Bearer <key>`. It reconnects with backoff (1 s, doubling to 60 s) and pings every 25 s.
- The middleware posts `{event: "order.created" | "order.cancelled", order}` to `<relay>/webhooks/<hubId>`, signed with `X-Relay-Signature: sha256=<HMAC of the body with the hub's webhook secret>`. Each event for an order is kept once.
- Orders refer to the Hub's own menu item, size and add-on ids, because the menu the platforms show was pushed from the Hub.
- The relay delivers each webhook until the Hub acknowledges it. The Hub handles each relay id once, and an aggregator order id once per channel.
- A new order becomes an aggregator order (`DELIVERY`, the channel's markup), sent to the kitchen at once, entered as the "Online orders" user. That user is hidden from Admin → Users and can't sign in.
- An order the Hub can't enter (unknown channel, unavailable dish) is acknowledged as failed. It is kept for staff, who can key it in or retry it, and the platform isn't told to reject it.
- A cancellation from the platform cancels the order while it is still open; a billed order is left for the counter.
- Back to the platform: `order-status` ACCEPTED when the order is entered, READY once every item is ready, CANCELLED when staff cancel it. `menu` lists active dishes in active categories, without liquor (it can't be sold through an aggregator). `availability` goes when a dish is turned off or on.
- The relay stores everything first and forwards it to `<middleware>/<menu | availability | order-status>`. It sends `Authorization: Bearer <middleware key>` and `Idempotency-Key`, and retries failures from 5 s, doubling up to an hour, 12 times.

### Admin / platform
`GET /audit-logs?entityType=&entityId=&actorId=` [`audit.view`] · `GET /health` (no auth: db, disk, printer, sync status)

**Backups** [`backup.manage`], implemented in Sprint 5B (WP 5.8), contracts `packages/contracts/src/http/backups.ts`:

| Method | Path | Notes |
|---|---|---|
| GET | `/backups` | `{data, backupDir, copyDir}`: each backup's file, size, kind (SCHEDULED, MANUAL, PRE_MIGRATION, PRE_RESTORE, IMPORTED), status (AVAILABLE, PRUNED, MISSING), schema version, second copy |
| POST | `/backups` | A backup now (201) |
| GET | `/backups/{id}/download` | The `.rbak` file |
| POST | `/backups/import` | Body: the `.rbak` file as `application/octet-stream`; header `X-Backup-Passphrase`. Checked (checksum, passphrase, integrity) before it is listed. `422 BACKUP_UNREADABLE` / `BACKUP_UNAVAILABLE` |
| POST | `/backups/{id}/restore` | `{confirm: "RESTORE", passphrase?}` → `202 {backup, restarting: true}`. Verifies the file, takes a PRE_RESTORE backup, stages the decrypted copy and restarts the Hub, which swaps it in before opening the database. Clients see the socket drop and resync. A passphrase is needed only for a backup made with a different one |

A `.rbak` file is a one-line header (format, time, kind, scrypt parameters and salt, schema version, organisation, SHA-256) followed by a SQLCipher database (AES-256, per-page HMAC) keyed with the key derived from the owner's backup passphrase. It never opens with the Hub's own database key, and opens on any PC with the passphrase. Backups run hourly when something changed, are kept 7 hourly / 30 daily / 12 monthly (10 of each other kind), and are copied to `RESTRO_BACKUP_COPY_DIR` (USB drive / NAS) when set.

## 3. Endpoints (Phases 2–6)

### Inventory (Phase 2)
Implemented in Phase 2. Contracts: `packages/contracts/src/http/inventory.ts`; routes `apps/server/src/http/routes/inventory.ts`.

Quantities are integer milli-units of the item's base unit (g, ml or pc: 2.5 kg of rice = `2500000`); costs are paise per 1000 base units (per kg, per litre, per 1000 pieces). Balances, levels and average cost are per branch.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/units?includeRetired=` | `inventory.view` or `menu.manage` (the recipe editor) | g, kg, ml, l, pc, dozen, tray and the restaurant's own, with `baseCode` and `toBaseMilli` (a crate of 24 pieces = `24000`), `isCustom`, `isActive`, `conversionLocked` |
| POST | `/units` | `inventory.manage_items` | `{name, baseCode, toBaseMilli}`. The name is unique whatever its case, built-in and retired units included (`409 UNIT_NAME_TAKEN`): letters of any script, digits, spaces and `( ) / & -`, at most 30. Pieces come whole |
| PATCH | `/units/{id}` | `inventory.manage_items` | `{version, name?, toBaseMilli?, isActive?}`, custom units only. `toBaseMilli` is fixed once a purchase order or receipt was written in the unit (`409 UNIT_CONVERSION_LOCKED`). `isActive:false` retires it, refused while an active item is bought in it or an open purchase uses it (`409 UNIT_IN_USE`) |
| GET | `/inventory-items?includeRetired=` | `inventory.view` or `menu.manage` | Each with stock `qtyMilli`, `avgCostPerBase`, `value`, `level` (OUT / LOW / OK / OVER against the reorder and maximum levels) |
| GET/POST/PATCH | `/inventory-items`, `/inventory-items/{id}` | `inventory.manage_items` | `{sku, name, nameTranslations, category, baseUnit, purchaseUnitId, isPerishable, shelfLifeDays, reorderLevelMilli, maxLevelMilli}`. `409 SKU_TAKEN`; `422 UNIT_MISMATCH` (purchase unit of another kind); the base unit is fixed once stock has moved; `isActive:false` retires it, refused while a recipe or add-on uses it (`409 INGREDIENT_IN_USE`) |
| GET | `/recipes?menuItemId=` | `inventory.view` or `menu.manage` | With cost per portion at today's average cost, the menu price and food-cost % (`foodCostBp`) |
| POST | `/recipes` | `inventory.manage_items` | `{menuItemId, variantId|null, yieldPortions, ingredients[{inventoryItemId, qtyMilli, wastageBp}]}`, quantities per `yieldPortions` portions. A variant without its own recipe uses the dish's. `409 RECIPE_EXISTS` |
| PATCH | `/recipes/{id}` | `inventory.manage_items` | `{version, yieldPortions?, ingredients?, isActive?}`; `isActive:false` removes it (`204`) |
| GET/PUT | `/addons/{id}/ingredients` | read: `inventory.view` or `menu.manage`; PUT: `inventory.manage_items` | The full list per add-on per portion (extra cheese = 30 g cheese) |
| POST | `/stock/receipts` | `inventory.adjust` | Bought directly: `{lines[{inventoryItemId, qtyMilli, totalCost, batchNo?, expiresOn?}], reference?}` → `PURCHASE` movements, weighted average cost, a batch for perishables (expiry defaults to the shelf life) |
| POST | `/stock/opening` | `inventory.adjust` | Same lines, once per item, before it is first received (sales before it are fine; `409 STOCK_ALREADY_MOVED`) |
| POST | `/stock/wastage` | `inventory.adjust` | `{lines[{inventoryItemId, qtyMilli}], reason}`, at average cost, earliest expiry first |
| POST | `/stock/adjustments` | `inventory.adjust` | `{lines[{inventoryItemId, qtyMilli (signed)}], reason}` |
| GET | `/stock/movements?inventoryItemId=&type=&from=&to=&before=&limit=` | `inventory.view` | Newest first, signed quantities and values, batch, reference (`ORDER_ITEM`, `RECEIPT`, `OPENING`, `WASTAGE`, `ADJUSTMENT`, `STOCK_COUNT`, `GRN_LINE`); `nextCursor` |
| GET | `/stock/alerts` | `inventory.view` | Out / low / over items, negative stock, batches with stock left that expire within 3 days (or have) |
| GET/POST | `/stock-counts`, `/stock-counts/{id}` | read: `inventory.view`; create: `inventory.count` | `{countType: OPENING|CLOSING|SPOT, notes}`; the sheet lists every active item with the balance now |
| PUT | `/stock-counts/{id}/lines` | `inventory.count` | `{version, lines[{inventoryItemId, countedQtyMilli|null}]}` merged into the draft |
| POST | `/stock-counts/{id}/post` | `inventory.adjust` | `{version}`: for each counted item, counted − what the books said when it was counted becomes an `ADJUSTMENT` (reference `STOCK_COUNT`), so sales during the count still count; items not counted are left alone |
| GET | `/reports/consumption?from=&to=` | `reports.inventory` | Per item: opening, received, sold (by recipe, net of reversals: the theoretical consumption), wastage, adjusted, count variance, closing, values, and `varianceBp` = −count variance ÷ sold (the Phase 2 exit criterion is under 5%) |
| GET | `/reports/inventory-valuation?from=&to=` | `reports.inventory` | The stock value (Phase 5), for 1 to 366 days. Per item:<br>• opening and closing quantity, each at that day's weighted average cost (`openingCostPerBase`, `closingCostPerBase`) and value;<br>• received, sold (by recipe), wastage and adjusted (counts, adjustments, returns and transfers out), each with the value it was posted at;<br>• `differenceValue`: closing less what opening and the movements add up to.<br>The average cost of a past day is worked out again from the ledger's receipts, so a day reads the same later. Stock at or below zero is valued at nil, so the difference is stock sold before it was received, plus rounding. Also gives `categories` (closing value, items in stock, share) by value, `totals`, and `books`: the Inventory account on `to` and the closing value less it |
| GET | `/reports/inventory-valuation.xlsx`, `.csv` (same query) | `reports.export` and `reports.inventory` | The stock value as a workbook (Summary, Categories, Items, with quantities by the kg, litre or piece) or as one CSV of those sheets |

Sales take stock automatically: see docs/03 §4.3. A sale is never blocked by stock (`INSUFFICIENT_STOCK` is reserved).

### Purchasing (Phase 3)
Implemented in Phase 3. Contracts: `packages/contracts/src/http/purchasing.ts`; routes `apps/server/src/http/routes/purchasing.ts`.

Quantities on POs and GRNs are milli-units of the line's purchase unit (2.5 kg = `2500` when the unit is kg); prices are paise per purchase unit; GST rates basis points. A line's unit must measure the item's base unit (`422 UNIT_MISMATCH`). PO and GRN numbers are gapless per branch, series and financial year: `KOL1/PO/2026-27/000001`, `KOL1/GRN/2026-27/000001`.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/vendors?includeRetired=`, `/vendors/{id}` | `vendors.view`, `po.create`, `po.approve` or `grn.post` | With `due` (posted GRNs less payments, in this branch) |
| POST/PATCH | `/vendors`, `/vendors/{id}` | `vendors.manage` | `{code, name, contactPerson, phone, email, address, taxId (GSTIN), paymentTermsDays}`; `409 VENDOR_CODE_TAKEN`; `isActive:false` retires (no new POs or GRNs) |
| GET | `/vendors/{id}/statement?from=&to=` | `vendors.view` or `vendor_payments.create` | Opening balance, bills (posted GRNs) and payments with a running balance, closing balance |
| GET | `/purchase-orders?status=&vendorId=`, `/purchase-orders/{id}` | as `/vendors` | The PO with received quantities per line and its GRNs |
| POST/PATCH | `/purchase-orders`, `/purchase-orders/{id}` | `po.create` | `{vendorId, expectedOn, notes, lines[{inventoryItemId, unitId, quantityMilli, unitPrice, taxRateBp}]}`; edited only as DRAFT |
| POST | `/purchase-orders/{id}/approve` | `po.approve` | `{version}`: DRAFT → APPROVED |
| POST | `/purchase-orders/{id}/send`, `/close` | `po.create` | APPROVED → SENT; PARTIALLY_RECEIVED or RECEIVED → CLOSED (closed short) |
| POST | `/purchase-orders/{id}/cancel` | `po.create` | `{version, reason}`, until goods arrive against it |
| GET | `/grns?status=&vendorId=&purchaseOrderId=`, `/grns/{id}` | as `/vendors` | With `paid` and `balance` |
| POST/PATCH | `/grns`, `/grns/{id}` | `grn.post` | Against an approved or sent PO (`purchaseOrderId`; lines may name the PO line, same item and unit) or direct from a vendor; `{vendorInvoiceNo, vendorInvoiceDate, notes, lines[{purchaseOrderLineId?, inventoryItemId, unitId, quantityMilli, rejectedQtyMilli, unitPrice, taxRateBp, batchNo?, expiresOn?}]}`; billed on what was accepted; edited only as DRAFT |
| POST | `/grns/{id}/post` | `grn.post` | `{version}`: accepted goods into stock (`PURCHASE` movements at the price before tax, with the tax when the vendor has no GSTIN; batches), the PO's received quantities and status (PARTIALLY_RECEIVED / RECEIVED), `inputTaxKind` CGST_SGST / IGST / NONE by the vendor's state, `dueOn` = bill date + payment terms |
| POST | `/grns/{id}/cancel` | `grn.post` | `{version, reason}`, a DRAFT only |
| GET | `/vendor-payments?vendorId=&from=&to=` | `vendors.view` or `vendor_payments.create` | |
| POST | `/vendor-payments` | `vendor_payments.create` | `{vendorId, grnId|null, method: CASH|BANK|UPI|CHEQUE, amount, reference, paidOn?}`; against a posted GRN never more than it owes (`409 OVERPAYMENT`); on account otherwise; not dated in the future |
| GET | `/reports/vendor-dues?asOf=` | `vendors.view` or `reports.financial` | Per vendor billed, paid, due, advance and ageing by days past due (not yet due, 1–30, 31–60, 61–90, over 90); on-account payments settle the oldest bills |

### Accounting (Phase 4)
Implemented in Phase 4. Contracts: `packages/contracts/src/http/accounting.ts`; routes `apps/server/src/http/routes/accounting.ts`.

Journals for bills, credit notes, payments, cancellations, GRNs, vendor payments and stock are posted by the system (docs/03 §4.4). Amounts are paise; a balance is on the account's normal side (debit for assets and expenses, credit for liabilities, equity and income). Seeded accounts have ids `<organisation id>:<code>`. Ranges are at most 366 days.

| Method | Path | Perm | Notes |
|---|---|---|---|
| GET | `/accounts` | `accounts.view`, `accounts.journal` or `expenses.manage` | The chart with this branch's balances and `systemTag` (CASH, BANK, CARD_UPI_CLEARING, AR, INVENTORY, AP, OUTPUT_CGST, SALES_FOOD, COGS …) |
| POST/PATCH | `/accounts`, `/accounts/{id}` | `accounts.journal` | `{code (3–6 digits), name, type, parentId}`; `409 ACCOUNT_CODE_TAKEN`; system accounts keep their type and stay active (`409 SYSTEM_ACCOUNT`); an account with postings keeps its type |
| GET | `/journal-entries?from=&to=&sourceType=&accountId=&before=&limit=`, `/journal-entries/{id}` | `accounts.view` or `accounts.journal` | Day book, newest first, with lines, the document number, who posted it (null: the system) and the reversal link |
| POST | `/journal-entries` | `accounts.journal` | Manual: `{entryDate, narration, lines[{accountId, debit, credit, partyType?, partyId?, memo?}]}`; must balance (`422 JOURNAL_UNBALANCED`); not in the future |
| POST | `/journal-entries/{id}/reverse` | `accounts.journal` | `{reason, entryDate?}`: a manual entry's mirror image (`409 ALREADY_REVERSED`); documents are corrected at the source (cancel or refund the bill, cancel the expense) |
| GET | `/expenses?from=&to=` | as `/accounts` | |
| POST | `/expenses` | `expenses.manage` | `{expenseAccountId (EXPENSE), paidFromAccountId (cash, bank, card/UPI clearing, or an asset account of the owner's own), amount, taxAmount (GST included, claimed as input CGST + SGST), description, reference, expenseDate?}` → posted at once |
| POST | `/expenses/{id}/cancel` | `expenses.manage` | `{version, reason}`: cancelled, its entry reversed |
| GET | `/ledgers/{accountId}?from=&to=` | `accounts.view` or `accounts.journal` | Opening balance, entries with the other accounts ("against") and a running balance, totals, closing |
| GET | `/ledgers/party/{CUSTOMER\|VENDOR\|EMPLOYEE}/{id}?from=&to=` | `accounts.view` or `accounts.journal` | What the customer owes us or we owe the vendor |
| GET | `/reports/trial-balance?asOf=` | `reports.financial` or `accounts.view` | Debit and credit balances per account; `balanced` |
| GET | `/reports/profit-and-loss?from=&to=` | `reports.financial` | Income (sales, liquor sales, service charge, rounding, less returns), cost of sales (cost of goods sold, wastage, stock adjustments), gross profit and margin, expenses, net profit |
| GET | `/reports/balance-sheet?asOf=` | `reports.financial` | Assets, liabilities, equity and the profit to date; `balanced` |
| GET | `/reports/cash-flow?from=&to=` | `reports.financial` | Cash, bank and card/UPI clearing (and accounts kept under them): opening, inflows and outflows by `CUSTOMERS`, `VENDORS`, `EXPENSES`, `STOCK`, `OTHER`, closing per account |
| GET | `/reports/gst-summary?from=&to=` | `reports.financial` | For GSTR-1: outward supplies per rate, B2B and B2C apart, net of credit notes; operator-paid aggregator supplies. For GSTR-3B: output tax, input credit (GRNs and expenses) and net payable per CGST, SGST, IGST and cess. Liquor VAT and surcharge apart |

### Phases 5–6 (outline)

| Phase | Group | Key endpoints |
|---|---|---|
| 5 | Reporting | Built: the sales report engine, GSTR-1, GSTR-3B, the VAT register, XLSX export and scheduled reports (see Reports above), and the stock value (`/reports/inventory-valuation`, see Inventory above) |
| 6 | Sync | `/sync/status`, `/sync/conflicts` (+`/resolve`), `/sync/retry` · cloud side: `POST /sync/push`, `GET /sync/pull` |

## 4. Bluetooth LE interface

The Hub exposes one GATT service, `RestroOS Hub`. UUIDs, frame codec, schemas and the route allow-list live in `packages/contracts/src/ble/` (import `@restroos/contracts/ble`); that code is the normative definition and this section summarises it.

| Attribute | UUID | Properties | Content |
|---|---|---|---|
| service | `c8ef0001-26b7-4e9e-97bd-541662ebe8e4` | primary, advertised | |
| `hub-info` | `c8ef0002-26b7-4e9e-97bd-541662ebe8e4` | read | JSON, at most 512 B: `{hubId, name (≤ 24 chars), urls: ["https://192.168.1.20:7400"] (1–3), caFingerprint (SHA-256 of the CA cert DER, lowercase hex), protocol: 1, mtu?}`. `mtu` is the ATT MTU negotiated with the central that is reading it. Web Bluetooth does not expose the MTU, so tablets use this value to size frames, or 23 if it is missing |
| `pairing` | `c8ef0003-26b7-4e9e-97bd-541662ebe8e4` | read (rotates every 60 s) | `{hubId, nonce (≥ 128 random bits, base64url), expiresAt (epoch ms)}`: the same one-time nonce the on-screen QR shows |
| `cmd-in` | `c8ef0004-26b7-4e9e-97bd-541662ebe8e4` | write, write without response | Frames of a request `{id, method, path, headers, body}` |
| `evt-out` | `c8ef0005-26b7-4e9e-97bd-541662ebe8e4` | notify | Frames of responses `{id, status, headers, body}` and of events (the §5 envelope `{type, seq, branchId, occurredAt, data}`) |

Values longer than MTU − 1 are read with Read Blob requests, which Chrome and Android do automatically. Each read value fits within the 512-byte attribute limit.

**Frames.** Each ATT write or notification carries one frame. Multi-byte fields are little-endian, as everywhere else in GATT.

| Offset | Size | Field |
|---|---|---|
| 0 | 2 | `msgId` u16: one counter per sender and direction, wraps at 65 536 |
| 2 | 2 | `seq` u16: 0, 1, 2, … within the message |
| 4 | 1 | `flags`: bit 0 `LAST`, bit 1 `COMPRESSED`, bits 2–7 reserved (0) |
| 5 | n | payload slice |

- **Size.** An ATT write or notification carries at most MTU − 3 bytes, and no attribute value may exceed 512 bytes. A frame is therefore at most `min(MTU − 3, 512)` bytes, and its payload at most `min(MTU − 3, 512) − 5` bytes: 15 B at MTU 23, 177 B at 185, 239 B at 247 and 507 B at 517. Every frame except the last is full. An empty message is one header-only `LAST` frame.
- **Compression.** When a compressor is available, a message of more than 512 B is gzip-compressed (RFC 1952) if that makes it smaller. Every frame of a compressed message carries `COMPRESSED`.
- **Limits.** A message may be at most 256 KiB on the wire and 256 KiB after decompression, and up to 65 536 frames. A partial message is dropped after 10 s with no new frame. At most 16 messages may be in progress per link.
- **Errors.** No frame is ever retransmitted. A frame whose `seq` was already received is dropped as a duplicate. A skipped or reordered `seq` drops the whole message (`GAP`), as do mixed `COMPRESSED` flags or an oversize message. A frame with reserved flag bits set is dropped. When a request goes unanswered, the client retries it with a new `msgId` and the same `Idempotency-Key`.
- **msgIds on `evt-out`.** The Hub uses one counter across all links. Some stacks (BlueZ's D-Bus API) send a notification to every subscribed central, so tablets must ignore responses whose `id` they did not send.

**Envelopes.** `path` is relative to `/api/v1` and may include a query string. Header names are lowercase. `authorization` carries the access JWT, and the same JWT and RBAC checks apply as over HTTPS. A response has `status`; an event has `type`.

**Allow-list.** The fallback channel accepts only: `POST /auth/refresh`, `GET|POST /orders`, `GET /orders/{id}`, `POST /orders/{id}/items`, `PATCH /orders/{id}/items/{itemId}`, `POST /orders/{id}/kots`, `GET /kitchen/kots`, `POST /kitchen/kots/{id}/status` and `POST /kitchen/kots/{id}/items/{itemId}/ready`. Any other route returns `403` with code `BLE_ROUTE_NOT_ALLOWED`. Routes that need an approver token are left out because `/auth/approve` is not on the list either. The device must already have been paired over LAN or QR.

**Open items for Phase 1.5:**
- **Refresh token.** BLE has no cookie jar, so the Android app needs another way to present its refresh token to `/auth/refresh`.
- **Pairing nonce exposure.** Anyone within radio range can read the nonce, which can be 10–30 m and outside the restaurant, while the QR needs line of sight. Pairing therefore needs a confirmation on the Hub.
- **Event acks.** `resume`/`ack` for events over BLE are not designed yet.
- **Spike results.** The Sprint 1 spike (`spikes/bluetooth/RUNBOOK.md`) records measured throughput, latency and link limits.

## 5. WebSocket protocol

Implemented in Sprint 4. Contracts: `packages/contracts/src/ws/messages.ts`. Gateway: `apps/server/src/ws/gateway.ts`.

Endpoint `ws://<hub>:7400/ws` or `wss://<hub>:7443/ws`. The access token is never put in the URL (it would end up in logs): the first message must be `{type:"auth", token}`, sent again after every token refresh. Without it the server closes the socket after 5 s with code `4401`. A paired TOKEN_DISPLAY device with nobody signed in sends `token: null` and is recognised by its device cookie.

```jsonc
// server → client
{ "type": "hello", "seq": 18230, "topics": ["floor", "tokens"] }
{ "type": "kitchen.kot.fired", "seq": 18233, "branchId": "…", "occurredAt": "…", "data": { "kot": { /* Kot */ } } }
// client → server
{ "type": "auth", "token": "<access JWT>" }
{ "type": "resume", "lastSeq": 18233 }
{ "type": "ping" }
```

Every message carries the **current state** of one entity (never a diff), so clients keep the one with the highest `version`. One command's events are coalesced: firing an order sends one `ordering.order.updated`, not one per event.

| Message | Topic | Payload |
|---|---|---|
| `floor.table.status_changed` | floor | tableId, status, orderId, version |
| `ordering.order.updated` | floor | order summary (after any order or KOT change) |
| `kitchen.kot.fired` | kitchen | full KOT with items, notes, add-ons |
| `kitchen.kot.status_changed` | kitchen, floor | from, to, full KOT (captains alert on READY) |
| `kitchen.kot.updated` | kitchen | full KOT (item bumped or cancelled, chef assigned, moved by a merge) |
| `kitchen.kot.delayed` | kitchen | kotId, overdueSeconds; once per KOT, from a 15 s scan; not replayed |
| `token.ready` | tokens | tokenNo, orderId |
| `menu.changed` | floor, kitchen | none: refetch `GET /menu` (304 if unchanged) |
| `floor.reservations.changed` | floor | none: refetch `GET /reservations` and `GET /floor` |
| `floor.qr_requests.changed` | floor | none: refetch `GET /qr-requests` |

**Topics follow permissions**, re-checked every 60 s: `floor` with `tables.view`, `billing.create` or `floor.manage`; `kitchen` with `kds.view`; `tokens` for everyone. When the token expires or the session is revoked the server sends `unauthenticated` and only `tokens` messages flow until a fresh `auth`. `billing.invoice.paid` and `notification.created` arrive with Sprint 5.

**Gap recovery**: on reconnect the client sends `{type:"resume", lastSeq}` and the server replays the latest state of every entity changed since, from `domain_events`. If more than 2,000 events were missed, or `lastSeq` is ahead of the Hub (a restored backup), it answers `{type:"resync"}` and the client refetches. A client that can't keep up (over 1 MB buffered) is disconnected with `4408` and resumes.
