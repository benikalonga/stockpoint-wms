import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { issueSchema, receiveSchema, toMinor, transferSchema } from '@stockpoint/shared';
import { Card, Field } from '../components/ui';
import { bumpBalance, db } from '../db/local';
import { useWarehouse } from '../hooks/useWarehouse';
import { syncManager } from '../sync/manager';

const REASONS = ['SALE', 'PRODUCTION', 'DAMAGE', 'INTERNAL_USE', 'RETURN_TO_SUPPLIER'] as const;

export function Movement() {
  const { kind = 'receive' } = useParams();
  const nav = useNavigate();
  const { code, locations, currency } = useWarehouse();
  const items = useLiveQuery(() => db.items.orderBy('sku').toArray(), [], []);
  const allLocations = useLiveQuery(() => db.locations.toArray(), [], []);
  const [f, setF] = useState({ sku: '', location: '', qty: '', unitCost: '', reason: 'SALE', reference: '', toWarehouse: code, toLocation: '' });
  const [error, setError] = useState<string | null>(null);
  const item = items.find((i) => i.sku === f.sku);
  const available = useLiveQuery(async () => (item && f.location ? (await db.balances.get(`${code}:${f.location}:${item.id}`))?.qty ?? 0 : null), [item?.id, f.location, code]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!item) return setError('Pick an item');
    const id = crypto.randomUUID();
    const qty = Number(f.qty);
    let parsed;
    if (kind === 'receive') {
      let unitCost = 0;
      try { unitCost = toMinor(f.unitCost || '0', currency); } catch { return setError('Invalid unit cost'); }
      parsed = receiveSchema.safeParse({ id, warehouseCode: code, locationCode: f.location, sku: f.sku, qty, unitCost, currency, reference: f.reference || undefined });
    } else if (kind === 'issue') {
      parsed = issueSchema.safeParse({ id, warehouseCode: code, locationCode: f.location, sku: f.sku, qty, reason: f.reason, reference: f.reference || undefined });
    } else {
      parsed = transferSchema.safeParse({ id, sku: f.sku, qty, from: { warehouseCode: code, locationCode: f.location }, to: { warehouseCode: f.toWarehouse, locationCode: f.toLocation } });
    }
    if (!parsed.success) return setError(parsed.error.issues.map((i) => i.message).join('; '));
    if (kind !== 'receive' && (available ?? 0) < qty) return setError(`Only ${available ?? 0} on hand at ${f.location}`);

    await db.transaction('rw', db.balances, db.outbox, async () => {
      if (kind === 'receive') await bumpBalance(item, code, f.location, qty);
      else await bumpBalance(item, code, f.location, -qty);
      if (kind === 'transfer') await bumpBalance(item, f.toWarehouse, f.toLocation, qty);
      await syncManager.enqueue('stock', kind, parsed.data);
    });
    nav('/');
  };

  const title = { receive: 'Goods receipt', issue: 'Goods issue', transfer: 'Stock transfer' }[kind] ?? 'Movement';
  return (
    <Card title={`${title} · ${code}`}>
      <form className="form" onSubmit={submit}>
        <div className="grid">
          <Field label="Item (scan or pick)">
            <input list="skus" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value.toUpperCase() })} placeholder="SKU" required autoFocus />
            <datalist id="skus">{items.map((i) => <option key={i.id} value={i.sku}>{i.name}</option>)}</datalist>
          </Field>
          <Field label={kind === 'transfer' ? 'From location' : 'Location'} hint={available !== null && kind !== 'receive' ? `On hand: ${available}` : undefined}>
            <select value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} required>
              <option value="">—</option>
              {locations.map((l) => <option key={l.id} value={l.code}>{l.code} · {l.zone}</option>)}
            </select>
          </Field>
          <Field label={`Quantity${item ? ` (${item.uom})` : ''}`}><input type="number" min={1} value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} required /></Field>
          {kind === 'receive' && <Field label={`Unit cost (${currency})`}><input inputMode="decimal" value={f.unitCost} onChange={(e) => setF({ ...f, unitCost: e.target.value })} required /></Field>}
          {kind === 'issue' && (
            <Field label="Reason">
              <select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select>
            </Field>
          )}
          {kind === 'transfer' && (
            <>
              <Field label="To warehouse">
                <input value={f.toWarehouse} onChange={(e) => setF({ ...f, toWarehouse: e.target.value.toUpperCase(), toLocation: '' })} required />
              </Field>
              <Field label="To location">
                <select value={f.toLocation} onChange={(e) => setF({ ...f, toLocation: e.target.value })} required>
                  <option value="">—</option>
                  {allLocations.filter((l) => l.warehouseCode === f.toWarehouse).map((l) => <option key={l.id} value={l.code}>{l.code} · {l.zone}</option>)}
                </select>
              </Field>
            </>
          )}
          {kind !== 'transfer' && <Field label="Reference"><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value.toUpperCase() })} placeholder="DOC_REF" /></Field>}
        </div>
        {error && <p className="error">{error}</p>}
        <button className="primary">Post {kind}</button>
        <p className="muted">Costs are assigned server-side using FIFO layers; inter-warehouse transfers carry their original cost.</p>
      </form>
    </Card>
  );
}
