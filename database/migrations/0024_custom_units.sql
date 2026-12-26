-- Units a restaurant makes itself, with their conversion: a crate of 24
-- pieces, a sack of 50 kg, a teaspoon of 5 g. They sit beside the seven
-- built-in units (0002) and work everywhere those do. A custom unit's code is
-- its name, which is what screens show. One that isn't needed any more is
-- retired (is_active = 0), never deleted: old purchases still point at it.
ALTER TABLE units ADD COLUMN is_custom INTEGER NOT NULL DEFAULT 0 CHECK (is_custom IN (0,1));
ALTER TABLE units ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1));
ALTER TABLE units ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Purchase orders and receipts keep quantities in the unit they were written
-- in, so whether one uses a unit is asked before its conversion changes.
CREATE INDEX ix_po_lines_unit ON purchase_order_lines(unit_id);
CREATE INDEX ix_grn_lines_unit ON grn_lines(unit_id);
