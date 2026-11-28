import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { itemUpsertSchema, UOMS } from '@stockpoint/shared';
import { Card, Field, PendingTag } from '../components/ui';
import { db, type Item } from '../db/local';
import { syncManager } from '../sync/manager';

const blank = { sku: '', name: '', uom: 'EA', category: 'GENERAL', reorderPoint: '0', reorderQty: '0', leadTimeDays: '7' };

export function Items() {
  const items = useLiveQuery(() => db.items.orderBy('sku').toArray(), [], []);
  const [editing, setEditing] = useState<Item | null>(null);
  const [f, setF] = useState(blank);
  const [error, setError] = useState<string | null>(null);

  const edit = (i: Item) => {
    setEditing(i);
    setF({ sku: i.sku, name: i.name, uom: i.uom, category: i.category, reorderPoint: String(i.reorderPoint), reorderQty: String(i.reorderQty), leadTimeDays: String(i.leadTimeDays) });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = itemUpsertSchema.safeParse({
      id: editing?.id ?? crypto.randomUUID(), sku: f.sku, name: f.name, uom: f.uom, category: f.category,
      reorderPoint: Number(f.reorderPoint), reorderQty: Number(f.reorderQty), leadTimeDays: Number(f.leadTimeDays), baseVersion: editing?.version ?? 0,
    });
    if (!parsed.success) return setError(parsed.error.issues.map((i) => i.message).join('; '));
    const { baseVersion, ...rest } = parsed.data;
    await db.transaction('rw', db.items, db.outbox, async () => {
      await db.items.put({ ...rest, version: baseVersion, _pending: 1 });
      await syncManager.enqueue('item', 'upsert', parsed.data, editing ? undefined : { table: 'items', id: rest.id });
    });
    setEditing(null);
    setF(blank);
    setError(null);
  };

  return (
    <>
      <Card title="Item master">
        <table>
          <thead><tr><th>SKU</th><th>Name</th><th>UoM</th><th className="num">ROP</th><th className="num">ROQ</th><th className="num">Lead d</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} onClick={() => edit(i)} style={{ cursor: 'pointer' }}>
                <td>{i.sku}</td><td>{i.name} <PendingTag pending={i._pending} /></td><td>{i.uom}</td>
                <td className="num">{i.reorderPoint}</td><td className="num">{i.reorderQty}</td><td className="num">{i.leadTimeDays}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title={editing ? `Edit ${editing.sku} (v${editing.version})` : 'New item (inventory manager)'}>
        <form className="form" onSubmit={submit}>
          <div className="grid">
            <Field label="SKU"><input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value.toUpperCase() })} required /></Field>
            <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
            <Field label="UoM"><select value={f.uom} onChange={(e) => setF({ ...f, uom: e.target.value })}>{UOMS.map((u) => <option key={u}>{u}</option>)}</select></Field>
            <Field label="Category"><input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value.toUpperCase() })} /></Field>
            <Field label="Reorder point"><input type="number" min={0} value={f.reorderPoint} onChange={(e) => setF({ ...f, reorderPoint: e.target.value })} /></Field>
            <Field label="Reorder qty"><input type="number" min={0} value={f.reorderQty} onChange={(e) => setF({ ...f, reorderQty: e.target.value })} /></Field>
            <Field label="Lead time (days)"><input type="number" min={0} value={f.leadTimeDays} onChange={(e) => setF({ ...f, leadTimeDays: e.target.value })} /></Field>
          </div>
          {error && <p className="error">{error}</p>}
          <div className="row">
            <button className="primary">Save</button>
            {editing && <button type="button" onClick={() => (setEditing(null), setF(blank))}>Cancel</button>}
          </div>
        </form>
      </Card>
    </>
  );
}
