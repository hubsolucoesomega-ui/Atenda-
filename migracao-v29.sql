-- v29: quem recebe o aviso de todas as visitas, gestão e RH (opcional: o sistema cria a tabela sozinho ao salvar).
CREATE TABLE IF NOT EXISTS visit_notify (id INTEGER PRIMARY KEY CHECK (id = 1), managers TEXT NOT NULL DEFAULT '', rh TEXT NOT NULL DEFAULT '');
