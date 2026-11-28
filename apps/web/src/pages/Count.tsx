import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { countVariances, formatMinor } from '@stockpoint/shared';
import { Card, Empty, Field } from '../components/ui';
import { db } from '../db/local';
import { useWarehouse } from '../hooks/useWarehouse';
import { syncManager } from '../sync/manager';

interface Line { key: string; locationCode: string; sku: string; countedQty: number }

export function Count() {
  const { code, locations, currency } = useWarehouse();
  const [location, setLocation] = useState('');
  const [sku, setSku] = useState('');
  const [qty, setQty] = useState('1');
  const [lines, setLines] = useState<Line[]>([]);
  const system = useLiveQuery(async () => new Map((await db.balances.where('warehouseCode').equals(code).toArray()).map((b) => [`${b.locationCode}|${b.sku}`, b.qty])), [code], new Map<string, number>());
  const history = useLiveQuery(() => db.counts.where('warehouseCode').equals(code).reverse().sortBy('postedAt'), [code], []);
  const variances = countVariances(system, lines);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!location || !sku) return;
    setLines([...lines, { key: crypto.randomUUID(), locationCode: location, sku: sku.toUpperCase(), countedQty: Number(qty) }]);
    setSku('');
    setQty('1');
  };

  const submit = async () => {
    if (!confirm(`Post count with ${variances.length} variance line(s)? Stock will be adjusted.`)) return;
    await syncManager.enqueue('count', 'submit', { id: crypto.randomUUID(), warehouseCode: code, lines: lines.map(({ key: _k, ...l }) => l) });
    setLines([]);
  };

  return (
    <>
      <Card title={`Cycle count · ${code}`}>
        <form className="form" onSubmit={add}>
          <div className="grid">
            <Field label="Location">
              <select value={location} onChange={(e) => setLocation(e.target.value)} required>
                <option value="">—</option>
                {locations.map((l) => <option key={l.id} value={l.code}>{l.code}</option>)}
              </select>
            </Field>
            <Field label="Scan SKU"><input value={sku} onChange={(e) => setSku(e.target.value)} required /></Field>
            <Field label="Qty counted"><input type="number" min={0} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          </div>
          <button>Add line</button>
        </form>
      </Card>
      <Card title={`Lines (${lines.length})`} actions={<button className="primary" disabled={!lines.length} onClick={() => void submit()}>Post count</button>}>
        {lines.length === 0 && <Empty>Scan items to start counting. Uncounted bins are not changed.</Empty>}
        <table>
          <thead><tr><th>Location</th><th>SKU</th><th className="num">Counted</th><th className="num">System</th><th /></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td>{l.locationCode}</td><td>{l.sku}</td><td className="num">{l.countedQty}</td><td className="num">{system.get(`${l.locationCode}|${l.sku}`) ?? 0}</td>
                <td><button className="danger" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {variances.length > 0 && <p className="muted">Variances: {variances.map((v) => `${v.locationCode}/${v.sku} ${v.delta > 0 ? '+' : ''}${v.delta}`).join(', ')}</p>}
      </Card>
      <Card title="Posted counts">
        <ul className="list">
          {history.map((c) => (
            <li key={c.id}><span>{new Date(c.postedAt).toLocaleString()} · {c.lines} lines · {c.variances.length} variances</span><strong>{formatMinor(c.valueImpact, currency)}</strong></li>
          ))}
        </ul>
      </Card>
    </>
  );
}
