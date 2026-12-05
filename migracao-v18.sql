-- v18: Despesas de viagem (Autopag) — uma linha por chamado.
CREATE TABLE IF NOT EXISTS travel_expenses (
  ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
  date_from TEXT NOT NULL DEFAULT '',
  date_to TEXT NOT NULL DEFAULT '',
  km REAL NOT NULL DEFAULT 0,
  vehicle_rental REAL NOT NULL DEFAULT 0,
  fuel REAL NOT NULL DEFAULT 0,
  food REAL NOT NULL DEFAULT 0,
  lodging REAL NOT NULL DEFAULT 0,
  daily_rate REAL NOT NULL DEFAULT 0,
  reimbursement REAL NOT NULL DEFAULT 0,
  invoice_sent INTEGER NOT NULL DEFAULT 0,
  invoice_attachment_id TEXT REFERENCES attachments(id),
  closed INTEGER NOT NULL DEFAULT 0,
  updated_text TEXT NOT NULL DEFAULT ''
);
