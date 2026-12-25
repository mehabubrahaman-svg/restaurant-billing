import type { Cradle } from '../container';

/**
 * Prints each KOT on its station's printer as soon as it's fired, after the
 * order's transaction has committed. A printer problem never blocks the
 * order: the KDS shows the ticket anyway, and it can be reprinted.
 */
export function printKotsWhenFired(
  cradle: Pick<Cradle, 'eventBus' | 'printService' | 'logger'>,
): () => void {
  return cradle.eventBus.subscribe('KotFired', async (event) => {
    try {
      await cradle.printService.printKot(event.aggregateId, event.branchId, false);
    } catch (error) {
      cradle.logger.warn({ err: error, kotId: event.aggregateId }, 'KOT not printed');
    }
  });
}

/**
 * Tells a kitchen that works from paper to stop: a cancellation slip on the
 * station's printer when an item it still has is cancelled, one slip per KOT
 * when it's the whole order. (The KDS shows both by itself.) What was already
 * served is left out: there is nothing to stop.
 */
export function printKotCancellations(
  cradle: Pick<Cradle, 'eventBus' | 'printService' | 'logger'>,
): () => void {
  const print = async (branchId: string, kotId: string, itemIds: ReadonlySet<string>) => {
    try {
      await cradle.printService.printKot(kotId, branchId, false, itemIds);
    } catch (error) {
      cradle.logger.warn({ err: error, kotId }, 'KOT cancellation not printed');
    }
  };
  const stopItems = cradle.eventBus.subscribe('OrderItemCancelled', async (event) => {
    const p = event.payload as {
      cancelledItemId: string;
      kotId: string | null;
      was: string;
      wholeOrder: boolean;
    };
    if (p.kotId === null || p.was === 'SERVED' || p.wholeOrder) return;
    await print(event.branchId, p.kotId, new Set([p.cancelledItemId]));
  });
  const stopOrders = cradle.eventBus.subscribe('OrderCancelled', async (event) => {
    const { stopped } = event.payload as { stopped: { itemId: string; kotId: string }[] };
    const byKot = new Map<string, Set<string>>();
    for (const { itemId, kotId } of stopped)
      byKot.set(kotId, (byKot.get(kotId) ?? new Set()).add(itemId));
    for (const [kotId, itemIds] of byKot) await print(event.branchId, kotId, itemIds);
  });
  return () => {
    stopItems();
    stopOrders();
  };
}
