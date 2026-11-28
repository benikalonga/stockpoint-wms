import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { Card, Empty, PendingTag, Stat } from '../components/ui';
import { db } from '../db/local';
import { useWarehouse } from '../hooks/useWarehouse';

export function Stock() {
  const { code, warehouse } = useWarehouse();
  const [q, setQ] = useState('');
  const data = useLiveQuery(async () => {
    const [balances, items] = await Promise.all([db.balances.where('warehouseCode').equals(code).toArray(), db.items.toArray()]);
    const byItem = new Map(items.map((i) => [i.id, i]));
    const totals = new Map<string, number>();
    for (const b of balances) totals.set(b.itemId, (totals.get(b.itemId) ?? 0) + b.qty);
    return {
      rows: balances.filter((b) => b.qty !== 0 && (!q || b.sku.includes(q.toUpperCase()))).sort((a, b) => a.sku.localeCompare(b.sku) || a.locationCode.localeCompare(b.locationCode)),
      byItem,
      low: items.filter((i) => (totals.get(i.id) ?? 0) <= i.reorderPoint),
      skus: totals.size,
    };
  }, [code, q]);

  return (
    <>
      <Card title={`${warehouse?.label ?? code}`}>
        <div className="grid">
          <Stat label="SKUs in stock" value={data?.skus ?? 0} />
          <Stat label="At / below reorder point" value={data?.low.length ?? 0} tone={data?.low.length ? 'warn' : 'ok'} />
        </div>
        {!!data?.low.length && <p className="muted">Reorder: {data.low.map((i) => i.sku).join(', ')}</p>}
      </Card>
      <Card title="On hand by location" actions={<input placeholder="Filter SKU" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '12rem' }} />}>
        {!data?.rows.length && <Empty>No stock recorded in {code}.</Empty>}
        <table>
          <thead><tr><th>SKU</th><th>Description</th><th>Location</th><th className="num">Qty</th></tr></thead>
          <tbody>
            {data?.rows.map((b) => (
              <tr key={b.id}>
                <td>{b.sku}</td>
                <td>{data.byItem.get(b.itemId)?.name}</td>
                <td>{b.locationCode}</td>
                <td className="num">{b.qty} {data.byItem.get(b.itemId)?.uom} <PendingTag pending={b._pending} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
