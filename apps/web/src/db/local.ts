import type { Table } from 'dexie';
import type { CurrencyCode } from '@stockpoint/shared';
import { BASE_STORES, BaseDb, type Pending } from './base';

export interface Warehouse { id: string; code: string; label: string; currency: CurrencyCode }
export interface Location { id: string; warehouseCode: string; code: string; zone: string }
export interface Item extends Pending { id: string; sku: string; name: string; uom: string; category: string; reorderPoint: number; reorderQty: number; leadTimeDays: number; version: number }
export interface Balance extends Pending { id: string; itemId: string; sku: string; warehouseCode: string; locationCode: string; qty: number }
export interface Move extends Pending { id: string; type: string; itemId: string; warehouseCode: string; locationCode: string; qty: number; totalCost: number; reason: string | null; reference: string | null; createdAt: string }
export interface CountDoc { id: string; warehouseCode: string; lines: number; variances: Array<{ locationCode: string; sku: string; delta: number }>; valueImpact: number; postedAt: string }

class StockDb extends BaseDb {
  declare warehouses: Table<Warehouse, string>;
  declare locations: Table<Location, string>;
  declare items: Table<Item, string>;
  declare balances: Table<Balance, string>;
  declare moves: Table<Move, string>;
  declare counts: Table<CountDoc, string>;

  constructor() {
    super('stockpoint');
    this.version(1).stores({
      ...BASE_STORES,
      warehouses: 'id',
      locations: 'id, warehouseCode',
      items: 'id, &sku, category',
      balances: 'id, warehouseCode, itemId, [warehouseCode+locationCode]',
      moves: 'id, warehouseCode, itemId, createdAt',
      counts: 'id, warehouseCode, postedAt',
    });
  }
}

export const db = new StockDb();

export const ENTITY_TABLES: Record<string, string> = {
  warehouse: 'warehouses',
  location: 'locations',
  item: 'items',
  balance: 'balances',
  move: 'moves',
  count: 'counts',
};

/** Apply an optimistic quantity change to a local balance row. */
export async function bumpBalance(item: Item, warehouseCode: string, locationCode: string, delta: number): Promise<void> {
  const id = `${warehouseCode}:${locationCode}:${item.id}`;
  const cur = await db.balances.get(id);
  await db.balances.put({ id, itemId: item.id, sku: item.sku, warehouseCode, locationCode, qty: (cur?.qty ?? 0) + delta, _pending: 1 });
}
