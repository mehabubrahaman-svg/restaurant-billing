import { UnitNameSchema, type BaseUnit, type Unit } from '@restroos/contracts';
import { Alert, Button, cn, Dialog, Field, Input, SegmentedControl, TYPO } from '@restroos/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { api } from '../../api/endpoints';
import { useErrorMessage } from '../../lib/errors';
import { toast } from '../toast/toast-store';
import { storeUnit } from './inventory-queries';
import { MILLI_PER_BASE, parseQuantity, quantityText, unitsFor } from './quantity';
import { QuantityField, type QuantityDraft } from './stock-controls';
import { useStockFormat } from './use-stock-format';

export const BASE_UNITS: readonly BaseUnit[] = ['g', 'ml', 'pc'];

/** What a unit holds, as the dialog starts with it: 50 kg rather than 50,000 g. */
function holdsDraft(unit: Unit | null, choices: readonly Unit[], base: BaseUnit): QuantityDraft {
  const baseUnit = choices.find((u) => u.code === base) ?? choices[0]!;
  if (unit === null) return { text: '', unitId: baseUnit.id };
  const large = choices.find(
    (u) => (u.code === 'kg' || u.code === 'l') && unit.toBaseMilli >= u.toBaseMilli,
  );
  for (const u of large === undefined ? [baseUnit] : [large, baseUnit]) {
    const text = quantityText(unit.toBaseMilli, u.toBaseMilli);
    if (text !== null) return { text, unitId: u.id };
  }
  return { text: '', unitId: baseUnit.id };
}

/**
 * Add or change one of the restaurant's own units: its name and what one of
 * it holds ("Crate" = 24 pc, "Sack" = 50 kg). Opened from the Units page and
 * from "Bought in" on a stock item, where the kind is already known.
 */
export function UnitDialog({
  unit,
  base,
  units,
  onClose,
  onSaved,
}: {
  unit: Unit | null;
  /** Set when the kind is given (from an item): no choice is shown. */
  base?: BaseUnit | undefined;
  /** Active units, to say what it holds in (10 dozen, 5 kg). */
  units: readonly Unit[];
  onClose: () => void;
  onSaved?: ((unit: Unit) => void) | undefined;
}) {
  const { t } = useTranslation();
  const format = useStockFormat();
  const queryClient = useQueryClient();
  const errorMessage = useErrorMessage();
  const [kind, setKind] = useState<BaseUnit>(unit?.baseCode ?? base ?? 'pc');
  const choicesOf = (b: BaseUnit) => unitsFor(b, units).filter((u) => u.id !== unit?.id);
  const choices = choicesOf(kind);
  const [name, setName] = useState(unit?.name ?? '');
  const [holds, setHolds] = useState<QuantityDraft>(() => holdsDraft(unit, choices, kind));
  const [errors, setErrors] = useState<{ name?: string; holds?: string }>({});
  const locked = unit?.conversionLocked === true;

  const heldIn = choices.find((u) => u.id === holds.unitId);
  const toBaseMilli = heldIn === undefined ? null : parseQuantity(holds.text, heldIn.toBaseMilli);
  const shownName = name.trim();

  const save = useMutation({
    mutationFn: async (change: 'save' | 'retire' | 'restore') => {
      if (unit !== null && change !== 'save') {
        return api.inventory.updateUnit(unit.id, {
          version: unit.version,
          isActive: change === 'restore',
        });
      }
      const found: typeof errors = {};
      const parsedName = UnitNameSchema.safeParse(name);
      if (!parsedName.success) found.name = t('inventory.unit.errors.name');
      if (!locked) {
        if (toBaseMilli === null || toBaseMilli <= 0)
          found.holds = t('inventory.unit.errors.holds');
        else if (kind === 'pc' && toBaseMilli % MILLI_PER_BASE !== 0)
          found.holds = t('inventory.unit.errors.wholePieces');
      }
      setErrors(found);
      if (!parsedName.success || Object.keys(found).length > 0) return null;
      if (unit === null) {
        return api.inventory.createUnit({
          name: parsedName.data,
          baseCode: kind,
          toBaseMilli: toBaseMilli!,
        });
      }
      return api.inventory.updateUnit(unit.id, {
        version: unit.version,
        name: parsedName.data,
        ...(locked ? {} : { toBaseMilli: toBaseMilli! }),
      });
    },
    onSuccess: (saved, change) => {
      if (saved === null) return;
      storeUnit(queryClient, saved);
      toast(
        t(
          change === 'retire'
            ? 'inventory.unit.retired'
            : change === 'restore'
              ? 'inventory.unit.restored'
              : 'inventory.unit.saved',
          { name: saved.name },
        ),
      );
      onSaved?.(saved);
      onClose();
    },
    onError: (error) => {
      if (isApiError(error, 'UNIT_NAME_TAKEN')) setErrors({ name: errorMessage(error) });
    },
  });
  const busy = save.isPending;

  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      dismissible={!busy}
      closeLabel={t('common.close')}
      title={
        unit === null ? t('inventory.unit.add') : t('inventory.unit.editNamed', { name: unit.name })
      }
      footer={
        <>
          {unit !== null && (
            <Button
              variant={unit.isActive ? 'destructive' : 'secondary'}
              className="me-auto"
              disabled={busy}
              onClick={() => save.mutate(unit.isActive ? 'retire' : 'restore')}
            >
              {unit.isActive ? t('common.retire') : t('common.restore')}
            </Button>
          )}
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => save.mutate('save')} disabled={busy}>
            {busy ? t('common.saving') : t('common.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {save.isError && !isApiError(save.error, 'UNIT_NAME_TAKEN') && (
          <Alert tone="danger" role="alert">
            {errorMessage(save.error)}
            {isApiError(save.error, 'VERSION_CONFLICT') && ` ${t('common.reload')}`}
          </Alert>
        )}
        <Field
          label={t('inventory.unit.name')}
          hint={t('inventory.unit.nameHint')}
          required
          error={errors.name}
        >
          {(p) => (
            <Input
              {...p}
              maxLength={30}
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        {unit === null && base === undefined && (
          <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className={cn(TYPO.labelMedium, 'mb-1.5')}>
              {t('inventory.unit.measures')}
            </legend>
            <SegmentedControl<BaseUnit>
              className="self-start"
              aria-label={t('inventory.unit.measures')}
              value={kind}
              onValueChange={(next) => {
                setKind(next);
                setHolds((h) => ({
                  text: h.text,
                  unitId: holdsDraft(null, choicesOf(next), next).unitId,
                }));
              }}
              options={BASE_UNITS.map((u) => ({ value: u, label: t(`inventory.baseUnits.${u}`) }))}
            />
          </fieldset>
        )}
        {locked ? (
          <Alert tone="info" title={format.conversion(unit) ?? undefined}>
            {t('inventory.unit.locked')}
          </Alert>
        ) : (
          <QuantityField
            label={
              shownName === ''
                ? t('inventory.unit.holds')
                : t('inventory.unit.holdsNamed', { name: shownName })
            }
            hint={t('inventory.unit.holdsHint')}
            required
            error={errors.holds}
            value={holds}
            units={choices}
            onChange={setHolds}
          />
        )}
      </div>
    </Dialog>
  );
}
