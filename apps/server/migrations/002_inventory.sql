-- Inventory bounded context: perpetual inventory with FIFO cost layers per warehouse.

CREATE TABLE IF NOT EXISTS warehouses (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  label VARCHAR(80) NOT NULL,
  currency CHAR(3) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS locations (
  warehouse_code VARCHAR(32) NOT NULL,
  code VARCHAR(16) NOT NULL,
  zone ENUM('RECEIVING', 'STORAGE', 'PICKING', 'QUARANTINE', 'DISPATCH') NOT NULL DEFAULT 'STORAGE',
  PRIMARY KEY (warehouse_code, code),
  CONSTRAINT fk_location_wh FOREIGN KEY (warehouse_code) REFERENCES warehouses (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS items (
  id CHAR(36) NOT NULL PRIMARY KEY,
  sku VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  uom VARCHAR(8) NOT NULL,
  category VARCHAR(32) NOT NULL,
  reorder_point INT NOT NULL DEFAULT 0,
  reorder_qty INT NOT NULL DEFAULT 0,
  lead_time_days SMALLINT NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uq_item_sku (sku)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_balances (
  item_id CHAR(36) NOT NULL,
  warehouse_code VARCHAR(32) NOT NULL,
  location_code VARCHAR(16) NOT NULL,
  qty INT NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, warehouse_code, location_code),
  KEY idx_balance_wh (warehouse_code),
  CONSTRAINT fk_balance_item FOREIGN KEY (item_id) REFERENCES items (id),
  CONSTRAINT fk_balance_location FOREIGN KEY (warehouse_code, location_code) REFERENCES locations (warehouse_code, code),
  CONSTRAINT chk_balance_qty CHECK (qty >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cost_layers (
  id CHAR(36) NOT NULL PRIMARY KEY,
  item_id CHAR(36) NOT NULL,
  warehouse_code VARCHAR(32) NOT NULL,
  qty_received INT NOT NULL,
  qty_remaining INT NOT NULL,
  unit_cost BIGINT NOT NULL,
  received_at DATETIME(3) NOT NULL,
  source_move_id CHAR(36) NOT NULL,
  KEY idx_layer_fifo (item_id, warehouse_code, received_at),
  CONSTRAINT chk_layer_qty CHECK (qty_remaining >= 0 AND qty_remaining <= qty_received)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Immutable movement journal: the audit trail and the source for usage statistics.
CREATE TABLE IF NOT EXISTS stock_moves (
  id CHAR(36) NOT NULL PRIMARY KEY,
  move_type ENUM('RECEIPT', 'ISSUE', 'TRANSFER_OUT', 'TRANSFER_IN', 'RELOCATE', 'ADJUST_IN', 'ADJUST_OUT') NOT NULL,
  item_id CHAR(36) NOT NULL,
  warehouse_code VARCHAR(32) NOT NULL,
  location_code VARCHAR(16) NOT NULL,
  qty INT NOT NULL,
  total_cost BIGINT NOT NULL,
  cost_detail JSON NOT NULL,
  reason VARCHAR(32) NULL,
  reference VARCHAR(64) NULL,
  group_id CHAR(36) NOT NULL,
  actor_id VARCHAR(64) NOT NULL,
  device_id VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_move_item (item_id, warehouse_code, created_at),
  KEY idx_move_group (group_id),
  CONSTRAINT fk_move_item FOREIGN KEY (item_id) REFERENCES items (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cycle_counts (
  id CHAR(36) NOT NULL PRIMARY KEY,
  warehouse_code VARCHAR(32) NOT NULL,
  count_lines JSON NOT NULL,
  variances JSON NOT NULL,
  value_impact BIGINT NOT NULL,
  counted_by VARCHAR(64) NOT NULL,
  posted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
