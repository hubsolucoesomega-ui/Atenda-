-- v23: Despesas de viagem ida e volta + EPIs e exames do técnico (tipos de EPI, entregas com certificado assinado, exames com vencimento).
ALTER TABLE travel_expenses ADD COLUMN round_trip INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS epi_types (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
INSERT OR IGNORE INTO epi_types (id, name, active) VALUES ('epi-luva', 'Luva', 1);
INSERT OR IGNORE INTO epi_types (id, name, active) VALUES ('epi-oculos', 'Óculos de proteção', 1);
INSERT OR IGNORE INTO epi_types (id, name, active) VALUES ('epi-colete', 'Colete', 1);
INSERT OR IGNORE INTO epi_types (id, name, active) VALUES ('epi-protetor', 'Protetor auricular', 1);

CREATE TABLE IF NOT EXISTS epi_items (
  id TEXT PRIMARY KEY,
  technician TEXT NOT NULL,
  epi_type TEXT NOT NULL,
  product_line TEXT NOT NULL DEFAULT '',
  ca_number TEXT NOT NULL DEFAULT '',
  delivered_on TEXT NOT NULL,
  expires_on TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Entregue',
  status_reason TEXT NOT NULL DEFAULT '',
  signed_name TEXT NOT NULL DEFAULT '',
  signed_at TEXT NOT NULL DEFAULT '',
  signature_png TEXT NOT NULL DEFAULT '',
  record_hash TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS exam_records (
  id TEXT PRIMARY KEY,
  technician TEXT NOT NULL,
  exam_type TEXT NOT NULL,
  performed_on TEXT NOT NULL,
  expires_on TEXT NOT NULL DEFAULT '',
  file_link TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
