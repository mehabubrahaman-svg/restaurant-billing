-- Until an order is billed, the captain, the cashier, a manager or an admin
-- can change or cancel it on their own, also what the kitchen already has
-- (with a reason, kept in the audit log). New restaurants get this from the
-- role templates; this gives it to the roles existing restaurants already have.
-- A restaurant that wants a manager's PIN for it again takes the two
-- permissions away from the role in Admin -> Roles.
INSERT OR IGNORE INTO role_permissions (role_id, permission_id, granted_at)
  SELECT r.id, p.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM roles r
    JOIN permissions p ON p.code IN ('orders.item_cancel', 'orders.cancel')
   WHERE r.code IN ('ADMIN', 'MANAGER', 'CASHIER', 'CAPTAIN') AND r.deleted_at IS NULL;
