import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/local';
import { useSession } from '../sync/session';

export function useWarehouse() {
  const { scope } = useSession();
  const code = scope.split(',')[0] || 'WH_MAIN';
  const warehouse = useLiveQuery(() => db.warehouses.get(code), [code]);
  const locations = useLiveQuery(() => db.locations.where('warehouseCode').equals(code).toArray(), [code], []);
  return { code, warehouse, locations, currency: warehouse?.currency ?? 'USD' };
}
