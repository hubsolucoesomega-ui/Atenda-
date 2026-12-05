-- v22: Google Agenda automática (OAuth) — cria/atualiza o evento sozinho ao agendar uma visita.
ALTER TABLE agenda_items ADD COLUMN google_event_id TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS google_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  client_id TEXT NOT NULL DEFAULT '',
  client_secret TEXT NOT NULL DEFAULT '',
  refresh_token TEXT NOT NULL DEFAULT '',
  calendar_id TEXT NOT NULL DEFAULT 'primary',
  oauth_state TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0,
  last_sync_text TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO google_config (id, client_id, client_secret, refresh_token, calendar_id, oauth_state, enabled, last_sync_text) VALUES (1, '', '', '', 'primary', '', 0, '');
