-- v21: E-mail ao cliente (Resend) — envia o relatório de encerramento por e-mail assim que é validado.
CREATE TABLE IF NOT EXISTS email_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  api_key TEXT NOT NULL DEFAULT '',
  from_email TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0,
  last_test_text TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO email_config (id, api_key, from_email, enabled, last_test_text) VALUES (1, '', '', 0, '');
