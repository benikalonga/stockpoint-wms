import { randomUUID } from 'node:crypto';
import { emit } from '../sync/engine';
import { itemChange } from '../domain/inventory';
import { pool, withTx } from './pool';

async function main(): Promise<void> {
  await withTx(async (conn) => {
    const warehouses = [['WH_MAIN', 'MAIN_WAREHOUSE'], ['WH_BRANCH', 'BRANCH_WAREHOUSE']] as const;
    for (const [code, label] of warehouses) {
      await conn.query('INSERT IGNORE INTO warehouses VALUES (?, ?, ?)', [code, label, 'USD']);
      await emit(conn, [{ entity: 'warehouse', id: code, data: { id: code, code, label, currency: 'USD' } }]);
      const locs: Array<[string, string]> = [['RCV', 'RECEIVING'], ['A-01', 'STORAGE'], ['A-02', 'STORAGE'], ['B-01', 'PICKING'], ['QRT', 'QUARANTINE'], ['DSP', 'DISPATCH']];
      for (const [loc, zone] of locs) {
        await conn.query('INSERT IGNORE INTO locations VALUES (?, ?, ?)', [code, loc, zone]);
        await emit(conn, [{ entity: 'location', id: `${code}:${loc}`, scope: code, data: { id: `${code}:${loc}`, warehouseCode: code, code: loc, zone } }]);
      }
    }
    const items = [
      ['CEM-50KG', 'Cement bag 50kg', 'EA', 'BUILDING', 100, 400, 14],
      ['RBR-12MM', 'Rebar 12mm x 12m', 'EA', 'BUILDING', 200, 500, 21],
      ['PNT-WHT-20L', 'Paint white 20L', 'EA', 'FINISHING', 20, 60, 10],
      ['CBL-2.5MM', 'Electrical cable 2.5mm (100m)', 'BOX', 'ELECTRICAL', 15, 40, 7],
      ['PPE-HLM', 'Safety helmet', 'EA', 'SAFETY', 30, 100, 5],
    ] as const;
    for (const [sku, name, uom, category, rp, rq, lt] of items) {
      const [exists] = await conn.query('SELECT id FROM items WHERE sku = ?', [sku]);
      if (exists) continue;
      const id = randomUUID();
      await conn.query('INSERT INTO items (id, sku, name, uom, category, reorder_point, reorder_qty, lead_time_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [id, sku, name, uom, category, rp, rq, lt]);
      const [row] = await conn.query('SELECT * FROM items WHERE id = ?', [id]);
      await emit(conn, [itemChange(row)]);
    }
  });
  console.log('Seed complete.');
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
