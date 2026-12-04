-- v16: Setores viram Produção / Assistência Técnica / Engenharia (mesmos ids e "type", só o nome muda).
UPDATE sectors SET name = 'Produção'            WHERE id = 'store';
UPDATE sectors SET name = 'Assistência Técnica' WHERE id = 'internal';
UPDATE sectors SET name = 'Engenharia'          WHERE id = 'external';

-- Remove o campo "Departamento" (redundante com Tipo de chamado/Setor).
DELETE FROM ticket_fields WHERE id = 'departamento';

-- "Motivo da solicitação" deixa de existir como campo próprio: suas opções agora são o "Tipo de chamado"
-- (categoria principal do chamado, ver CATEGORIES no worker.js). "Tipo de solicitação" fica como estava.
DELETE FROM ticket_fields WHERE id = 'motivo_solicitacao';

-- "Entrada de equipamento" volta a esse nome: agora é específico de chamados de Produção.
UPDATE ticket_fields SET label = 'Entrada de equipamento' WHERE id = 'entrada_equipamento';
