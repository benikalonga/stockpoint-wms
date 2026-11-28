import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout, type NavItem } from './components/Layout';
import { Count } from './pages/Count';
import { Items } from './pages/Items';
import { Movement } from './pages/Movement';
import { Settings } from './pages/Settings';
import { Stock } from './pages/Stock';
import { SyncIssues } from './pages/SyncIssues';

const NAV: NavItem[] = [
  { to: '/', label: 'Stock' },
  { to: '/move/receive', label: 'Receive' },
  { to: '/move/issue', label: 'Issue' },
  { to: '/move/transfer', label: 'Transfer' },
  { to: '/count', label: 'Count' },
  { to: '/items', label: 'Items' },
  { to: '/sync', label: 'Sync' },
  { to: '/settings', label: 'Settings' },
];

export function App() {
  return (
    <Layout title="StockPoint" nav={NAV}>
      <Routes>
        <Route path="/" element={<Stock />} />
        <Route path="/move/:kind" element={<Movement />} />
        <Route path="/count" element={<Count />} />
        <Route path="/items" element={<Items />} />
        <Route path="/sync" element={<SyncIssues />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
