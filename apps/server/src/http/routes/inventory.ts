import { inventoryValuationWorkbook } from '@restroos/application';
import {
  CalendarDateSchema,
  AdjustmentRequestSchema,
  CreateStockCountRequestSchema,
  OpeningStockRequestSchema,
  PostStockCountRequestSchema,
  SaveInventoryItemRequestSchema,
  SaveRecipeRequestSchema,
  SaveUnitRequestSchema,
  SaveStockCountLinesRequestSchema,
  SetAddonIngredientsRequestSchema,
  StockMovementsQuerySchema,
  StockReceiptRequestSchema,
  UpdateInventoryItemRequestSchema,
  UpdateRecipeRequestSchema,
  UpdateUnitRequestSchema,
  WastageRequestSchema,
  type AddonIngredients,
  type ConsumptionReport,
  type InventoryItem,
  type InventoryValuation,
  type InventoryItemsResponse,
  type Recipe,
  type RecipesResponse,
  type StockAlerts,
  type StockCount,
  type StockEntryResponse,
  type StockMovementsResponse,
  type Unit,
  type UnitsResponse,
} from '@restroos/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Cradle } from '../../container';
import { commandContext } from '../context';
import { HttpProblem } from '../problem';
import { checkRange, sendWorkbook } from './reports';

const IdParams = z.object({ id: z.uuid() });
/** Built-in units have ids like unit-kg. */
const UnitParams = z.object({ id: z.string().min(1).max(40) });
const ItemsQuery = z.object({ includeRetired: z.enum(['true', 'false']).default('false') });
const RecipesQuery = z.object({ menuItemId: z.uuid().optional() });
const DateString = CalendarDateSchema;
const RangeQuery = z.object({ from: DateString, to: DateString });
const MAX_RANGE_DAYS = 366;

const VIEW = { permission: 'inventory.view' } as const;
/** The menu editor shows a dish's recipe; the store room edits it. */
const RECIPE_VIEW = { permission: ['inventory.view', 'menu.manage'] } as const;
const MANAGE = { permission: 'inventory.manage_items' } as const;
const ADJUST = { permission: 'inventory.adjust' } as const;
const COUNT = { permission: 'inventory.count' } as const;

/** Phase 2 (docs/05 §3): items and levels, recipes, stock in and out, counts, alerts. */
export async function inventoryRoutes(app: FastifyInstance, { cradle }: { cradle: Cradle }) {
  const { inventoryService: inventory } = cradle;
  const branchOf = (r: FastifyRequest) => r.principal!.branchId;

  // The recipe editor needs the units too, for a menu manager without stock access.
  app.get('/units', { config: RECIPE_VIEW }, async (request): Promise<UnitsResponse> => {
    const { includeRetired } = ItemsQuery.parse(request.query);
    return { data: inventory.units(includeRetired === 'true') };
  });
  // The restaurant's own units and what each holds: a crate = 24 pieces.
  app.post('/units', { config: MANAGE }, async (request, reply): Promise<Unit> => {
    const unit = inventory.createUnit(
      SaveUnitRequestSchema.parse(request.body),
      commandContext(request),
    );
    reply.status(201);
    return unit;
  });
  app.patch('/units/:id', { config: MANAGE }, async (request): Promise<Unit> =>
    inventory.updateUnit(
      UnitParams.parse(request.params).id,
      UpdateUnitRequestSchema.parse(request.body),
      commandContext(request),
    ),
  );

  // ---- items -------------------------------------------------------------------
  app.get(
    '/inventory-items',
    { config: { permission: ['inventory.view', 'menu.manage'] } },
    async (request): Promise<InventoryItemsResponse> => {
      const { includeRetired } = ItemsQuery.parse(request.query);
      return { data: inventory.items(branchOf(request), includeRetired === 'true') };
    },
  );

  app.get('/inventory-items/:id', { config: VIEW }, async (request): Promise<InventoryItem> =>
    inventory.item(branchOf(request), IdParams.parse(request.params).id),
  );

  app.post('/inventory-items', { config: MANAGE }, async (request, reply) => {
    const item = inventory.createItem(
      SaveInventoryItemRequestSchema.parse(request.body),
      commandContext(request),
    );
    reply.status(201);
    return item;
  });

  app.patch('/inventory-items/:id', { config: MANAGE }, async (request): Promise<InventoryItem> =>
    inventory.updateItem(
      IdParams.parse(request.params).id,
      UpdateInventoryItemRequestSchema.parse(request.body),
      commandContext(request),
    ),
  );

  // ---- recipes -------------------------------------------------------------------
  app.get('/recipes', { config: RECIPE_VIEW }, async (request): Promise<RecipesResponse> => {
    const { menuItemId } = RecipesQuery.parse(request.query);
    return { data: inventory.recipes(menuItemId ?? null, branchOf(request)) };
  });

  app.post('/recipes', { config: MANAGE }, async (request, reply): Promise<Recipe> => {
    const recipe = inventory.createRecipe(
      SaveRecipeRequestSchema.parse(request.body),
      commandContext(request),
    );
    reply.status(201);
    return recipe;
  });

  /** `isActive: false` removes the recipe and answers 204. */
  app.patch('/recipes/:id', { config: MANAGE }, async (request, reply) => {
    const recipe = inventory.updateRecipe(
      IdParams.parse(request.params).id,
      UpdateRecipeRequestSchema.parse(request.body),
      commandContext(request),
    );
    if (recipe === null) return reply.status(204).send();
    return recipe;
  });

  app.get(
    '/addons/:id/ingredients',
    { config: RECIPE_VIEW },
    async (request): Promise<AddonIngredients> =>
      inventory.addonIngredients(IdParams.parse(request.params).id),
  );

  app.put(
    '/addons/:id/ingredients',
    { config: MANAGE },
    async (request): Promise<AddonIngredients> =>
      inventory.setAddonIngredients(
        IdParams.parse(request.params).id,
        SetAddonIngredientsRequestSchema.parse(request.body).ingredients,
        commandContext(request),
      ),
  );

  // ---- stock in and out ----------------------------------------------------------
  const entry = (path: string, run: (request: FastifyRequest) => StockEntryResponse) =>
    app.post(path, { config: ADJUST }, async (request, reply): Promise<StockEntryResponse> => {
      const result = run(request);
      reply.status(201);
      return result;
    });
  entry('/stock/receipts', (r) =>
    inventory.receive(StockReceiptRequestSchema.parse(r.body), commandContext(r)),
  );
  entry('/stock/opening', (r) =>
    inventory.opening(OpeningStockRequestSchema.parse(r.body), commandContext(r)),
  );
  entry('/stock/wastage', (r) =>
    inventory.wastage(WastageRequestSchema.parse(r.body), commandContext(r)),
  );
  entry('/stock/adjustments', (r) =>
    inventory.adjust(AdjustmentRequestSchema.parse(r.body), commandContext(r)),
  );

  app.get(
    '/stock/movements',
    { config: VIEW },
    async (request): Promise<StockMovementsResponse> => {
      const filter = StockMovementsQuerySchema.parse(request.query);
      const data = inventory.movements(branchOf(request), filter);
      return {
        data,
        nextCursor: data.length === filter.limit ? (data.at(-1)?.id ?? null) : null,
      };
    },
  );

  app.get('/stock/alerts', { config: VIEW }, async (request): Promise<StockAlerts> =>
    inventory.alerts(branchOf(request)),
  );

  // ---- stock counts ----------------------------------------------------------------
  app.get('/stock-counts', { config: VIEW }, async (request) => ({
    data: inventory.counts(branchOf(request)),
  }));

  app.get('/stock-counts/:id', { config: VIEW }, async (request): Promise<StockCount> =>
    inventory.count(branchOf(request), IdParams.parse(request.params).id),
  );

  app.post('/stock-counts', { config: COUNT }, async (request, reply): Promise<StockCount> => {
    const count = inventory.createCount(
      CreateStockCountRequestSchema.parse(request.body ?? {}),
      commandContext(request),
    );
    reply.status(201);
    return count;
  });

  app.put('/stock-counts/:id/lines', { config: COUNT }, async (request): Promise<StockCount> =>
    inventory.saveCountLines(
      IdParams.parse(request.params).id,
      SaveStockCountLinesRequestSchema.parse(request.body),
      commandContext(request),
    ),
  );

  /** Posting books the differences as adjustments, so it needs inventory.adjust. */
  app.post('/stock-counts/:id/post', { config: ADJUST }, async (request): Promise<StockCount> =>
    inventory.postCount(
      IdParams.parse(request.params).id,
      PostStockCountRequestSchema.parse(request.body),
      commandContext(request),
    ),
  );

  // ---- reports ------------------------------------------------------------------------
  const REPORT = { permission: 'reports.inventory' } as const;
  const rangeOf = (request: FastifyRequest) => {
    const { from, to } = RangeQuery.parse(request.query);
    checkRange(from, to, MAX_RANGE_DAYS);
    return { from, to };
  };
  app.get(
    '/reports/consumption',
    { config: REPORT },
    async (request): Promise<ConsumptionReport> => {
      const { from, to } = rangeOf(request);
      return inventory.consumption(branchOf(request), from, to);
    },
  );

  /** Phase 5: the stock value at weighted average cost, over a period and against the books. */
  app.get(
    '/reports/inventory-valuation',
    { config: REPORT },
    async (request): Promise<InventoryValuation> => {
      const { from, to } = rangeOf(request);
      return inventory.valuation(branchOf(request), from, to);
    },
  );
  for (const format of ['xlsx', 'csv'] as const) {
    // Exports need reports.export, and reading the report needs reports.inventory as well.
    app.get(
      `/reports/inventory-valuation.${format}`,
      { config: { permission: 'reports.export' } },
      async (request, reply) => {
        if (!request.principal!.permissions.has('reports.inventory')) {
          throw new HttpProblem(
            'FORBIDDEN',
            'you need the reports.inventory permission',
            undefined,
            'reports.inventory',
          );
        }
        const { from, to } = rangeOf(request);
        const view = inventory.valuation(branchOf(request), from, to);
        return sendWorkbook(
          reply,
          inventoryValuationWorkbook(view),
          `stock-value-${from}-to-${to}`,
          format,
        );
      },
    );
  }
}
