import { Router } from 'express';
import { z } from 'zod';
import { reorderSuggestion } from '@stockpoint/shared';
import { pool } from '../db/pool';
import { ah } from '../http/context';

export const domainRouter = Router();

const wh = z.object({ warehouse: z.string().min(1) });

/** Inventory valuation at FIFO cost, per item, for one warehouse. */
domainRouter.get(
  '/reports/valuation',
  ah(async (req, res) => {
    const { warehouse } = wh.parse(req.query);
    const rows = await pool.query(
      `SELECT i.sku, i.name, CAST(SUM(l.qty_remaining) AS SIGNED) AS qty, CAST(SUM(l.qty_remaining * l.unit_cost) AS SIGNED) AS value
       FROM cost_layers l JOIN items i ON i.id = l.item_id
       WHERE l.warehouse_code = ? AND l.qty_remaining > 0 GROUP BY i.sku, i.name ORDER BY value DESC`,
      [warehouse],
    );
    const [w] = await pool.query('SELECT currency FROM warehouses WHERE code = ?', [warehouse]);
    res.json({ warehouse, currency: w?.currency, total: rows.reduce((a: number, r: any) => a + Number(r.value), 0), items: rows });
  }),
);

/** Replenishment proposal using 30-day average issue rate and min/max parameters. */
domainRouter.get(
  '/reports/reorder',
  ah(async (req, res) => {
    const { warehouse } = wh.parse(req.query);
    const rows: any[] = await pool.query(
      `SELECT i.sku, i.name, i.reorder_point, i.reorder_qty, i.lead_time_days,
              CAST(COALESCE((SELECT SUM(qty) FROM stock_balances b WHERE b.item_id = i.id AND b.warehouse_code = ?), 0) AS SIGNED) AS on_hand,
              CAST(COALESCE((SELECT -SUM(qty) FROM stock_moves m WHERE m.item_id = i.id AND m.warehouse_code = ? AND m.move_type = 'ISSUE'
                             AND m.created_at >= NOW() - INTERVAL 30 DAY), 0) AS SIGNED) AS issued_30d
       FROM items i ORDER BY i.sku`,
      [warehouse, warehouse],
    );
    const proposals = rows
      .map((r) => ({
        sku: r.sku,
        name: r.name,
        onHand: r.on_hand,
        dailyUsage: r.issued_30d / 30,
        suggestedQty: reorderSuggestion({ sku: r.sku, onHand: r.on_hand, reorderPoint: r.reorder_point, reorderQty: r.reorder_qty, leadTimeDays: r.lead_time_days, dailyUsage: r.issued_30d / 30 }),
      }))
      .filter((p) => p.suggestedQty > 0);
    res.json({ warehouse, proposals });
  }),
);

domainRouter.get(
  '/items/:sku/moves',
  ah(async (req, res) => {
    const rows = await pool.query(
      `SELECT m.move_type, m.warehouse_code, m.location_code, m.qty, m.total_cost, m.reason, m.reference, m.actor_id, m.created_at
       FROM stock_moves m JOIN items i ON i.id = m.item_id WHERE i.sku = ? ORDER BY m.created_at DESC LIMIT 500`,
      [req.params.sku],
    );
    res.json({ sku: req.params.sku, moves: rows });
  }),
);
