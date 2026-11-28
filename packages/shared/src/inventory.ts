import { z } from 'zod';
import { CURRENCY_CODES, type CurrencyCode } from './money';
import { codeSchema, idSchema } from './sync';

export const UOMS = ['EA', 'BOX', 'KG', 'L', 'M'] as const;
const qty = z.number().int().positive().max(1_000_000_000);
const sku = z.string().regex(/^[A-Z0-9][A-Z0-9-]{2,31}$/, 'SKU: 3-32 chars A-Z, 0-9, -');
const loc = z.string().regex(/^[A-Z0-9-]{1,16}$/);

export const itemUpsertSchema = z.object({
  id: idSchema,
  sku,
  name: z.string().min(1).max(120),
  uom: z.enum(UOMS),
  category: codeSchema,
  reorderPoint: z.number().int().nonnegative(),
  reorderQty: z.number().int().nonnegative(),
  leadTimeDays: z.number().int().nonnegative().max(365),
  baseVersion: z.number().int().nonnegative(),
});

export const receiveSchema = z.object({
  id: idSchema,
  warehouseCode: codeSchema,
  locationCode: loc,
  sku,
  qty,
  unitCost: z.number().int().nonnegative(),
  currency: z.enum(CURRENCY_CODES as [CurrencyCode, ...CurrencyCode[]]),
  reference: z.string().max(64).optional(),
});

export const issueSchema = z.object({
  id: idSchema,
  warehouseCode: codeSchema,
  locationCode: loc,
  sku,
  qty,
  reason: z.enum(['SALE', 'PRODUCTION', 'DAMAGE', 'INTERNAL_USE', 'RETURN_TO_SUPPLIER']),
  reference: z.string().max(64).optional(),
});

export const transferSchema = z.object({
  id: idSchema,
  sku,
  qty,
  from: z.object({ warehouseCode: codeSchema, locationCode: loc }),
  to: z.object({ warehouseCode: codeSchema, locationCode: loc }),
}).refine((t) => t.from.warehouseCode !== t.to.warehouseCode || t.from.locationCode !== t.to.locationCode, 'Source and destination are identical');

export const countSubmitSchema = z.object({
  id: idSchema,
  warehouseCode: codeSchema,
  lines: z.array(z.object({ locationCode: loc, sku, countedQty: z.number().int().nonnegative() })).min(1).max(2000),
});

export interface CostLayer {
  id: string;
  qtyRemaining: number;
  unitCost: number;
  receivedAt: string;
}

export interface FifoTake {
  layerId: string;
  qty: number;
  unitCost: number;
}

/** Consume quantity from the oldest cost layers first. */
export function fifoConsume(layers: CostLayer[], quantity: number): { takes: FifoTake[]; totalCost: number } {
  const ordered = [...layers].filter((l) => l.qtyRemaining > 0).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  const available = ordered.reduce((a, l) => a + l.qtyRemaining, 0);
  if (available < quantity) throw new RangeError(`Insufficient stock: ${available} available, ${quantity} requested`);
  const takes: FifoTake[] = [];
  let left = quantity;
  for (const l of ordered) {
    if (!left) break;
    const take = Math.min(left, l.qtyRemaining);
    takes.push({ layerId: l.id, qty: take, unitCost: l.unitCost });
    left -= take;
  }
  return { takes, totalCost: takes.reduce((a, t) => a + t.qty * t.unitCost, 0) };
}

export function inventoryValue(layers: CostLayer[]): number {
  return layers.reduce((a, l) => a + l.qtyRemaining * l.unitCost, 0);
}

export interface CountVariance {
  locationCode: string;
  sku: string;
  systemQty: number;
  countedQty: number;
  delta: number;
}

/** Compare counted quantities to the system; uncounted locations are left untouched. */
export function countVariances(system: Map<string, number>, lines: Array<{ locationCode: string; sku: string; countedQty: number }>): CountVariance[] {
  const merged = new Map<string, { locationCode: string; sku: string; countedQty: number }>();
  for (const l of lines) {
    const key = `${l.locationCode}|${l.sku}`;
    const prev = merged.get(key);
    merged.set(key, { ...l, countedQty: (prev?.countedQty ?? 0) + l.countedQty });
  }
  return [...merged.entries()]
    .map(([key, l]) => {
      const systemQty = system.get(key) ?? 0;
      return { locationCode: l.locationCode, sku: l.sku, systemQty, countedQty: l.countedQty, delta: l.countedQty - systemQty };
    })
    .filter((v) => v.delta !== 0);
}

export interface ReorderInput {
  sku: string;
  onHand: number;
  reorderPoint: number;
  reorderQty: number;
  leadTimeDays: number;
  /** Average units issued per day over the look-back window. */
  dailyUsage: number;
}

/**
 * Min/max replenishment: when on-hand falls to the reorder point, order enough to
 * cover lead-time demand and get back above the reorder point, at least reorderQty.
 */
export function reorderSuggestion(i: ReorderInput): number {
  if (i.onHand > i.reorderPoint) return 0;
  const leadDemand = Math.ceil(i.dailyUsage * i.leadTimeDays);
  return Math.max(i.reorderQty, leadDemand + i.reorderPoint - i.onHand);
}
