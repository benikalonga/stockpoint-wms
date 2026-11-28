import { describe, expect, it } from 'vitest';
import { countVariances, fifoConsume, inventoryValue, reorderSuggestion } from './inventory';

const layers = [
  { id: 'b', qtyRemaining: 10, unitCost: 120, receivedAt: '2026-02-01' },
  { id: 'a', qtyRemaining: 5, unitCost: 100, receivedAt: '2026-01-01' },
];

describe('fifoConsume', () => {
  it('takes from the oldest layer first', () => {
    const r = fifoConsume(layers, 8);
    expect(r.takes).toEqual([{ layerId: 'a', qty: 5, unitCost: 100 }, { layerId: 'b', qty: 3, unitCost: 120 }]);
    expect(r.totalCost).toBe(5 * 100 + 3 * 120);
  });
  it('refuses to go negative', () => {
    expect(() => fifoConsume(layers, 16)).toThrow(/Insufficient/);
  });
  it('values inventory', () => {
    expect(inventoryValue(layers)).toBe(1700);
  });
});

describe('countVariances', () => {
  it('reports only differences and merges duplicate scans', () => {
    const system = new Map([['A1|SKU-1', 10], ['A1|SKU-2', 4]]);
    const v = countVariances(system, [
      { locationCode: 'A1', sku: 'SKU-1', countedQty: 6 },
      { locationCode: 'A1', sku: 'SKU-1', countedQty: 3 },
      { locationCode: 'A1', sku: 'SKU-2', countedQty: 4 },
      { locationCode: 'B2', sku: 'SKU-3', countedQty: 2 },
    ]);
    expect(v).toEqual([
      { locationCode: 'A1', sku: 'SKU-1', systemQty: 10, countedQty: 9, delta: -1 },
      { locationCode: 'B2', sku: 'SKU-3', systemQty: 0, countedQty: 2, delta: 2 },
    ]);
  });
});

describe('reorderSuggestion', () => {
  it('covers lead-time demand', () => {
    expect(reorderSuggestion({ sku: 'X', onHand: 50, reorderPoint: 20, reorderQty: 100, leadTimeDays: 7, dailyUsage: 5 })).toBe(0);
    expect(reorderSuggestion({ sku: 'X', onHand: 10, reorderPoint: 20, reorderQty: 30, leadTimeDays: 10, dailyUsage: 5 })).toBe(60);
    expect(reorderSuggestion({ sku: 'X', onHand: 10, reorderPoint: 20, reorderQty: 100, leadTimeDays: 2, dailyUsage: 1 })).toBe(100);
  });
});
