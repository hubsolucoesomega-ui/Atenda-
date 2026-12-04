-- v16: Setores viram Produção / Assistência Técnica / Engenharia (mesmos ids e "type", só o nome muda).
UPDATE sectors SET name = 'Produção'            WHERE id = 'store';
UPDATE sectors SET name = 'Assistência Técnica' WHERE id = 'internal';
UPDATE sectors SET name = 'Engenharia'          WHERE id = 'external';

-- Remove o campo "Departamento" (redundante com Tipo de chamado/Setor).
DELETE FROM ticket_fields WHERE id = 'departamento';

-- "Motivo da solicitação" é absorvido por "Tipo de solicitação" (todas as opções juntas).
UPDATE ticket_fields
  SET options_json = '{"list": ["Chamado técnico", "Entrada de equipamento", "Saída de equipamento", "Orçamento", "Aferição", "Atendimento Remoto", "Calibração", "Instalação de Balanças", "Instalação de Molduras", "Manutenção Corretiva", "Manutenção Preventiva", "Visita técnica"], "free": true}'
  WHERE id = 'tipo_solicitacao';
DELETE FROM ticket_fields WHERE id = 'motivo_solicitacao';

-- "Entrada de equipamento" volta a esse nome: agora é específico de chamados de Produção.
UPDATE ticket_fields SET label = 'Entrada de equipamento' WHERE id = 'entrada_equipamento';
