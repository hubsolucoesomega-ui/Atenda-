CREATE TABLE IF NOT EXISTS tickets_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  client_company TEXT NOT NULL,
  category TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('Urgente','Alta','Normal','Baixa')),
  status TEXT NOT NULL CHECK (status IN ('Novo','Em triagem','Em atendimento','Aguardando cliente','Resolvido','Cancelado')),
  agent TEXT NOT NULL DEFAULT 'Não atribuído',
  team TEXT NOT NULL DEFAULT '',
  sector_id TEXT,
  unit_id TEXT REFERENCES client_units(id),
  equipment_id TEXT REFERENCES client_equipment(id),
  sla TEXT NOT NULL DEFAULT 'ok' CHECK (sla IN ('ok','warning','late')),
  due_text TEXT NOT NULL DEFAULT '',
  created_text TEXT NOT NULL DEFAULT '',
  updated_text TEXT NOT NULL DEFAULT '',
  custom_json TEXT NOT NULL DEFAULT '{}',
  archived INTEGER NOT NULL DEFAULT 0,
  scheduled_from TEXT NOT NULL DEFAULT '',
  scheduled_to TEXT NOT NULL DEFAULT ''
);
INSERT INTO tickets_new (id, title, client_company, category, priority, status, agent, team, sector_id, unit_id, equipment_id, sla, due_text, created_text, updated_text, custom_json, archived)
  SELECT id, title, client_company, category, priority, status, agent, team, sector_id, unit_id, equipment_id, sla, due_text, created_text, updated_text, custom_json, archived FROM tickets;
DROP TABLE tickets;
ALTER TABLE tickets_new RENAME TO tickets;
