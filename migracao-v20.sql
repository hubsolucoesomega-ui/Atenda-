-- v20: Assistente de IA (resumo de chamados, análise de recorrência, tutoriais de autoatendimento).
CREATE TABLE IF NOT EXISTS ai_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  api_key TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0,
  last_test_text TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO ai_config (id, api_key, enabled, last_test_text) VALUES (1, '', 0, '');

CREATE TABLE IF NOT EXISTS self_help_guides (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  steps_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT ''
);
