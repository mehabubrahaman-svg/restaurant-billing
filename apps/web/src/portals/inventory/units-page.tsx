import type { Unit } from '@restroos/contracts';
import { Badge, Button, Pencil, Plus, Table, TBody, Td, Th, THead, Tr, TYPO } from '@restroos/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminHeader } from '../../features/admin/admin-layout';
import { QueryState } from '../../features/admin/query-state';
import { usePermission } from '../../features/auth/permissions';
import { useAllUnits } from '../../features/inventory/inventory-queries';
import { BASE_UNITS, UnitDialog } from '../../features/inventory/unit-dialog';
import { useStockFormat } from '../../features/inventory/use-stock-format';
import { MANAGE_PERMISSION } from './inventory-layout';

/** /inventory/units: the built-in units and the restaurant's own, each with what it holds. */
export function UnitsPage() {
  const { t } = useTranslation();
  const canManage = usePermission(MANAGE_PERMISSION);
  const units = useAllUnits();
  const [editing, setEditing] = useState<Unit | 'new' | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <AdminHeader
        title={t('inventory.unit.title')}
        description={t('inventory.unit.description')}
        actions={
          canManage ? (
            <Button onClick={() => setEditing('new')}>
              <Plus aria-hidden="true" />
              {t('inventory.unit.add')}
            </Button>
          ) : undefined
        }
      />
      <QueryState query={units}>
        {({ data }) => (
          <>
            <UnitsTable units={data} onEdit={canManage ? setEditing : null} />
            {editing !== null && (
              <UnitDialog
                unit={editing === 'new' ? null : editing}
                units={data.filter((u) => u.isActive)}
                onClose={() => setEditing(null)}
              />
            )}
          </>
        )}
      </QueryState>
    </div>
  );
}

function UnitsTable({
  units,
  onEdit,
}: {
  units: readonly Unit[];
  onEdit: ((unit: Unit) => void) | null;
}) {
  const { t } = useTranslation();
  const format = useStockFormat();
  return (
    <Table aria-label={t('inventory.unit.title')}>
      <THead>
        <Tr>
          <Th>{t('inventory.unit.unit')}</Th>
          <Th>{t('inventory.unit.conversionColumn')}</Th>
          {onEdit !== null && (
            <Th>
              <span className="sr-only">{t('inventory.fields.actions')}</span>
            </Th>
          )}
        </Tr>
      </THead>
      {BASE_UNITS.map((base) => (
        <TBody key={base}>
          <Tr className="bg-muted/50">
            <Th scope="rowgroup" colSpan={onEdit === null ? 2 : 3}>
              {t(`inventory.baseUnits.${base}`)}
            </Th>
          </Tr>
          {units
            .filter((u) => u.baseCode === base)
            .map((u) => {
              const label = format.unitLabel(u.code);
              return (
                <Tr key={u.id}>
                  <Td>
                    <span className="flex flex-wrap items-center gap-2">
                      <span className={TYPO.titleSmall}>{label}</span>
                      {!u.isCustom && (
                        <Badge variant="outline">{t('inventory.unit.builtIn')}</Badge>
                      )}
                      {!u.isActive && <Badge>{t('common.retired')}</Badge>}
                    </span>
                  </Td>
                  <Td className="tabular-nums">
                    {u.code === u.baseCode ? t('inventory.unit.isBase') : format.conversionText(u)}
                  </Td>
                  {onEdit !== null && (
                    <Td className="text-end">
                      {u.isCustom && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={t('inventory.unit.editNamed', { name: label })}
                          onClick={() => onEdit(u)}
                        >
                          <Pencil aria-hidden="true" />
                          {t('common.edit')}
                        </Button>
                      )}
                    </Td>
                  )}
                </Tr>
              );
            })}
        </TBody>
      ))}
    </Table>
  );
}
