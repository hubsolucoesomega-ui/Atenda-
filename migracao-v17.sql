-- v17: "Programação de execução" vira um intervalo (De/Até) em vez de uma data só.
ALTER TABLE tickets ADD COLUMN exec_to TEXT NOT NULL DEFAULT '';

-- Reordena os campos do Novo Chamado: Contato de cliente passa a vir depois de Cidade.
UPDATE ticket_fields SET position = 1002 WHERE id = 'tipo_atendimento';
UPDATE ticket_fields SET position = 1003 WHERE id = 'tipo_solicitacao';
UPDATE ticket_fields SET position = 1004 WHERE id = 'cidade';
UPDATE ticket_fields SET position = 1005 WHERE id = 'contato_cliente';
UPDATE ticket_fields SET position = 1006 WHERE id = 'entrada_equipamento';
