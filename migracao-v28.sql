-- v28: códigos de "Entrar sem senha" (opcional: o sistema cria a tabela sozinho no primeiro uso).
CREATE TABLE IF NOT EXISTS login_codes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, code_hash TEXT NOT NULL, link_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
