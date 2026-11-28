import { randomUUID } from 'node:crypto';
import {
  countSubmitSchema,
  countVariances,
  fifoConsume,
  issueSchema,
  itemUpsertSchema,
  receiveSchema,
  transferSchema,
  type CostLayer,
} from '@stockpoint/shared';
import type { Conn } from '../db/pool';
import { ConflictError, DomainError, NotFoundError, invariant } from '../errors';
import type { RequestContext } from '../http/context';
import type { Change, CommandRegistry } from '../sync/engine';

type MoveType = 'RECEIPT' | 'ISSUE' | 'TRANSFER_OUT' | 'TRANSFER_IN' | 'RELOCATE' | 'ADJUST_IN' | 'ADJUST_OUT';

function inScope(ctx: RequestContext, warehouse: string) {
  if (!ctx.roles.includes('INVENTORY_MANAGER') && !ctx.scopes.includes(warehouse)) {
    throw new DomainError(`Device is not assigned to warehouse ${warehouse}`, 'FORBIDDEN');
  }
}

export function itemChange(r: Record<string, any>): Change {
  return {
    entity: 'item',
    id: r.id,
    data: { id: r.id, sku: r.sku, name: r.name, uom: r.uom, category: r.category, reorderPoint: r.reorder_point, reorderQty: r.reorder_qty, leadTimeDays: r.lead_time_days, version: r.version },
  };
}

async function itemBySku(conn: Conn, sku: string) {
  const [i] = await conn.query('SELECT * FROM items WHERE sku = ?', [sku]);
  if (!i) throw new NotFoundError(`Item ${sku}`);
  return i;
}

async function assertLocation(conn: Conn, wh: string, loc: string) {
  const [l] = await conn.query('SELECT zone FROM locations WHERE warehouse_code = ? AND code = ?', [wh, loc]);
  invariant(l, `Unknown location ${wh}/${loc}`);
  return l;
}

async function balanceChange(conn: Conn, itemId: string, sku: string, wh: string, loc: string): Promise<Change> {
  const [b] = await conn.query('SELECT qty FROM stock_balances WHERE item_id = ? AND warehouse_code = ? AND location_code = ?', [itemId, wh, loc]);
  const id = `${wh}:${loc}:${itemId}`;
  return { entity: 'balance', id, scope: wh, data: { id, itemId, sku, warehouseCode: wh, locationCode: loc, qty: b?.qty ?? 0 } };
}

async function adjustBalance(conn: Conn, itemId: string, wh: string, loc: string, delta: number) {
  if (delta >= 0) {
    await conn.query(
      `INSERT INTO stock_balances (item_id, warehouse_code, location_code, qty) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE qty = qty + VALUES(qty)`,
      [itemId, wh, loc, delta],
    );
    return;
  }
  // Decrements use a guarded UPDATE: the CHECK constraint would reject an upsert's insert values.
  const r = await conn.query(
    'UPDATE stock_balances SET qty = qty + ? WHERE item_id = ? AND warehouse_code = ? AND location_code = ? AND qty >= ?',
    [delta, itemId, wh, loc, -delta],
  );
  if (r.affectedRows !== 1) throw new DomainError(`Insufficient stock at ${wh}/${loc}`, 'NEGATIVE_STOCK');
}

async function lockLayers(conn: Conn, itemId: string, wh: string): Promise<CostLayer[]> {
  const rows = await conn.query(
    'SELECT id, qty_remaining, unit_cost, received_at FROM cost_layers WHERE item_id = ? AND warehouse_code = ? AND qty_remaining > 0 ORDER BY received_at, id FOR UPDATE',
    [itemId, wh],
  );
  return rows.map((r: any) => ({ id: r.id, qtyRemaining: r.qty_remaining, unitCost: r.unit_cost, receivedAt: r.received_at }));
}

async function consume(conn: Conn, itemId: string, wh: string, qty: number) {
  const layers = await lockLayers(conn, itemId, wh);
  let result;
  try {
    result = fifoConsume(layers, qty);
  } catch (e) {
    throw new DomainError((e as Error).message, 'NEGATIVE_STOCK');
  }
  for (const t of result.takes) await conn.query('UPDATE cost_layers SET qty_remaining = qty_remaining - ? WHERE id = ?', [t.qty, t.layerId]);
  return result;
}

async function addLayer(conn: Conn, itemId: string, wh: string, qty: number, unitCost: number, moveId: string) {
  await conn.query(
    'INSERT INTO cost_layers (id, item_id, warehouse_code, qty_received, qty_remaining, unit_cost, received_at, source_move_id) VALUES (?, ?, ?, ?, ?, ?, NOW(3), ?)',
    [randomUUID(), itemId, wh, qty, qty, unitCost, moveId],
  );
}

async function recordMove(
  conn: Conn, ctx: RequestContext, m: { id?: string; type: MoveType; itemId: string; wh: string; loc: string; qty: number; cost: number; detail: unknown; reason?: string; reference?: string; groupId: string },
): Promise<Change> {
  const id = m.id ?? randomUUID();
  await conn.query(
    `INSERT INTO stock_moves (id, move_type, item_id, warehouse_code, location_code, qty, total_cost, cost_detail, reason, reference, group_id, actor_id, device_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, m.type, m.itemId, m.wh, m.loc, m.qty, m.cost, JSON.stringify(m.detail), m.reason ?? null, m.reference ?? null, m.groupId, ctx.actorId, ctx.deviceId],
  );
  return { entity: 'move', id, scope: m.wh, data: { id, type: m.type, itemId: m.itemId, warehouseCode: m.wh, locationCode: m.loc, qty: m.qty, totalCost: m.cost, reason: m.reason ?? null, reference: m.reference ?? null, groupId: m.groupId, createdAt: new Date().toISOString() } };
}

const itemUpsert = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  invariant(ctx.roles.includes('INVENTORY_MANAGER'), 'Requires role INVENTORY_MANAGER');
  const i = itemUpsertSchema.parse(data);
  const [cur] = await conn.query('SELECT * FROM items WHERE id = ? FOR UPDATE', [i.id]);
  if ((cur?.version ?? 0) !== i.baseVersion) throw new ConflictError('Item was changed by someone else', cur ? itemChange(cur).data : null);
  const [dup] = await conn.query('SELECT id FROM items WHERE sku = ? AND id <> ?', [i.sku, i.id]);
  if (dup) throw new ConflictError(`SKU ${i.sku} already exists`);
  const vals = [i.sku, i.name, i.uom, i.category, i.reorderPoint, i.reorderQty, i.leadTimeDays];
  if (cur) await conn.query('UPDATE items SET sku=?, name=?, uom=?, category=?, reorder_point=?, reorder_qty=?, lead_time_days=?, version = version + 1 WHERE id = ?', [...vals, i.id]);
  else await conn.query('INSERT INTO items (sku, name, uom, category, reorder_point, reorder_qty, lead_time_days, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [...vals, i.id]);
  const [row] = await conn.query('SELECT * FROM items WHERE id = ?', [i.id]);
  return [itemChange(row)];
};

const receive = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  const r = receiveSchema.parse(data);
  inScope(ctx, r.warehouseCode);
  const [wh] = await conn.query('SELECT currency FROM warehouses WHERE code = ?', [r.warehouseCode]);
  invariant(wh, `Unknown warehouse ${r.warehouseCode}`);
  invariant(wh.currency === r.currency, `Warehouse values stock in ${wh.currency}`);
  await assertLocation(conn, r.warehouseCode, r.locationCode);
  const item = await itemBySku(conn, r.sku);
  await adjustBalance(conn, item.id, r.warehouseCode, r.locationCode, r.qty);
  await addLayer(conn, item.id, r.warehouseCode, r.qty, r.unitCost, r.id);
  const move = await recordMove(conn, ctx, { id: r.id, type: 'RECEIPT', itemId: item.id, wh: r.warehouseCode, loc: r.locationCode, qty: r.qty, cost: r.qty * r.unitCost, detail: [{ qty: r.qty, unitCost: r.unitCost }], reference: r.reference, groupId: r.id });
  return [move, await balanceChange(conn, item.id, r.sku, r.warehouseCode, r.locationCode)];
};

const issue = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  const r = issueSchema.parse(data);
  inScope(ctx, r.warehouseCode);
  const loc = await assertLocation(conn, r.warehouseCode, r.locationCode);
  invariant(loc.zone !== 'QUARANTINE' || r.reason === 'DAMAGE' || r.reason === 'RETURN_TO_SUPPLIER', 'Quarantined stock can only be scrapped or returned');
  const item = await itemBySku(conn, r.sku);
  await adjustBalance(conn, item.id, r.warehouseCode, r.locationCode, -r.qty);
  const cost = await consume(conn, item.id, r.warehouseCode, r.qty);
  const move = await recordMove(conn, ctx, { id: r.id, type: 'ISSUE', itemId: item.id, wh: r.warehouseCode, loc: r.locationCode, qty: -r.qty, cost: -cost.totalCost, detail: cost.takes, reason: r.reason, reference: r.reference, groupId: r.id });
  return [move, await balanceChange(conn, item.id, r.sku, r.warehouseCode, r.locationCode)];
};

const transfer = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  const t = transferSchema.parse(data);
  inScope(ctx, t.from.warehouseCode);
  await assertLocation(conn, t.from.warehouseCode, t.from.locationCode);
  await assertLocation(conn, t.to.warehouseCode, t.to.locationCode);
  const item = await itemBySku(conn, t.sku);
  await adjustBalance(conn, item.id, t.from.warehouseCode, t.from.locationCode, -t.qty);
  await adjustBalance(conn, item.id, t.to.warehouseCode, t.to.locationCode, t.qty);
  const changes: Change[] = [];
  if (t.from.warehouseCode === t.to.warehouseCode) {
    // Bin-to-bin move: cost layers are per warehouse and stay untouched.
    changes.push(await recordMove(conn, ctx, { type: 'RELOCATE', itemId: item.id, wh: t.from.warehouseCode, loc: `${t.from.locationCode}>${t.to.locationCode}`.slice(0, 16), qty: t.qty, cost: 0, detail: t, groupId: t.id }));
  } else {
    // Inter-warehouse: carry the exact FIFO layers (and their costs) to the destination.
    const cost = await consume(conn, item.id, t.from.warehouseCode, t.qty);
    for (const take of cost.takes) await addLayer(conn, item.id, t.to.warehouseCode, take.qty, take.unitCost, t.id);
    changes.push(
      await recordMove(conn, ctx, { type: 'TRANSFER_OUT', itemId: item.id, wh: t.from.warehouseCode, loc: t.from.locationCode, qty: -t.qty, cost: -cost.totalCost, detail: cost.takes, groupId: t.id }),
      await recordMove(conn, ctx, { type: 'TRANSFER_IN', itemId: item.id, wh: t.to.warehouseCode, loc: t.to.locationCode, qty: t.qty, cost: cost.totalCost, detail: cost.takes, groupId: t.id }),
    );
  }
  changes.push(
    await balanceChange(conn, item.id, t.sku, t.from.warehouseCode, t.from.locationCode),
    await balanceChange(conn, item.id, t.sku, t.to.warehouseCode, t.to.locationCode),
  );
  return changes;
};

const countSubmit = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  const c = countSubmitSchema.parse(data);
  inScope(ctx, c.warehouseCode);
  const skus = [...new Set(c.lines.map((l) => l.sku))];
  const items: any[] = await conn.query('SELECT id, sku FROM items WHERE sku IN (?)', [skus]);
  const bySku = new Map(items.map((i) => [i.sku, i]));
  const missing = skus.filter((s) => !bySku.has(s));
  invariant(!missing.length, `Unknown SKUs: ${missing.join(', ')}`);
  for (const l of new Set(c.lines.map((x) => x.locationCode))) await assertLocation(conn, c.warehouseCode, l);

  const balances: any[] = await conn.query(
    'SELECT b.location_code, i.sku, b.qty FROM stock_balances b JOIN items i ON i.id = b.item_id WHERE b.warehouse_code = ? AND i.sku IN (?) FOR UPDATE',
    [c.warehouseCode, skus],
  );
  const system = new Map(balances.map((b) => [`${b.location_code}|${b.sku}`, b.qty as number]));
  const variances = countVariances(system, c.lines);
  const changes: Change[] = [];
  let valueImpact = 0;
  for (const v of variances) {
    const item = bySku.get(v.sku)!;
    await adjustBalance(conn, item.id, c.warehouseCode, v.locationCode, v.delta);
    if (v.delta < 0) {
      const cost = await consume(conn, item.id, c.warehouseCode, -v.delta);
      valueImpact -= cost.totalCost;
      changes.push(await recordMove(conn, ctx, { type: 'ADJUST_OUT', itemId: item.id, wh: c.warehouseCode, loc: v.locationCode, qty: v.delta, cost: -cost.totalCost, detail: cost.takes, reason: 'CYCLE_COUNT', groupId: c.id }));
    } else {
      // Found stock is valued at the most recent unit cost in this warehouse.
      const [last] = await conn.query('SELECT unit_cost FROM cost_layers WHERE item_id = ? AND warehouse_code = ? ORDER BY received_at DESC LIMIT 1', [item.id, c.warehouseCode]);
      const unitCost = last?.unit_cost ?? 0;
      await addLayer(conn, item.id, c.warehouseCode, v.delta, unitCost, c.id);
      valueImpact += v.delta * unitCost;
      changes.push(await recordMove(conn, ctx, { type: 'ADJUST_IN', itemId: item.id, wh: c.warehouseCode, loc: v.locationCode, qty: v.delta, cost: v.delta * unitCost, detail: [{ qty: v.delta, unitCost }], reason: 'CYCLE_COUNT', groupId: c.id }));
    }
    changes.push(await balanceChange(conn, item.id, v.sku, c.warehouseCode, v.locationCode));
  }
  await conn.query('INSERT INTO cycle_counts (id, warehouse_code, count_lines, variances, value_impact, counted_by) VALUES (?, ?, ?, ?, ?, ?)', [
    c.id, c.warehouseCode, JSON.stringify(c.lines), JSON.stringify(variances), valueImpact, ctx.actorId,
  ]);
  changes.push({ entity: 'count', id: c.id, scope: c.warehouseCode, data: { id: c.id, warehouseCode: c.warehouseCode, lines: c.lines.length, variances, valueImpact, countedBy: ctx.actorId, postedAt: new Date().toISOString() } });
  return changes;
};

export const inventoryCommands: CommandRegistry = {
  'item.upsert': itemUpsert,
  'stock.receive': receive,
  'stock.issue': issue,
  'stock.transfer': transfer,
  'count.submit': countSubmit,
};
