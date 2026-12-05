-- v19: EPIs e exames do chamado (aba recolhível ao abrir o chamado) + tela restrita de RH.
CREATE TABLE IF NOT EXISTS ticket_safety (
  ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
  epis TEXT NOT NULL DEFAULT '',
  exams TEXT NOT NULL DEFAULT '',
  updated_text TEXT NOT NULL DEFAULT ''
);
