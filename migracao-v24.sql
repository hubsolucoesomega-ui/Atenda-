-- v24: (1) nome do remetente do e-mail ao cliente (ex.: "Balança Omega") + envio manual do relatório validado;
--      (2) visita de vários dias vira UM agendamento só (com data final), em vez de um por dia.
ALTER TABLE email_config ADD COLUMN from_name TEXT NOT NULL DEFAULT 'Balança Omega';
ALTER TABLE agenda_items ADD COLUMN scheduled_to TEXT NOT NULL DEFAULT '';
