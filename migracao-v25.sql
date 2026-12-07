-- v25: remove os dados de demonstração do seed (colaboradores fictícios e os chamados de exemplo 1024-1031).
-- Só apaga os registros do seed; chamados e usuários reais não são tocados.
DELETE FROM closing_reports WHERE ticket_id BETWEEN 1024 AND 1031;
DELETE FROM closing_reports WHERE author_id IN ('ana','lucas','mariana','pedro','julia','paula')
                               OR reviewer_id IN ('ana','lucas','mariana','pedro','julia','paula');
DELETE FROM agenda_items WHERE id IN ('ag-1','ag-2');
DELETE FROM tasks WHERE id IN ('t1','t2','t3','t4');
DELETE FROM ticket_messages WHERE ticket_id BETWEEN 1024 AND 1031;
DELETE FROM tickets WHERE id BETWEEN 1024 AND 1031 AND title IN (
  'Problema no acesso ao sistema','Dúvida sobre integração da API','Atualização de dados cadastrais','Segunda via de boleto',
  'Erro ao exportar relatório mensal','Solicitação de proposta comercial','Falha na sincronização de dados','Configuração de novos usuários');
DELETE FROM employees WHERE user_id IN ('ana','lucas','mariana','pedro','julia','paula');
-- Chamados reais que estavam com um colaborador fictício como responsável voltam para "Não atribuído".
UPDATE tickets SET agent = 'Não atribuído' WHERE agent IN ('Ana Martins','Lucas Silva','Mariana Costa','Pedro Santos','Julia Oliveira','Paula Souza');
DELETE FROM users WHERE id IN ('ana','lucas','mariana','pedro','julia','paula')
  AND email IN ('ana@atenda.com.br','lucas@atenda.com.br','mariana@atenda.com.br','pedro@atenda.com.br','julia@atenda.com.br','paula@atenda.com.br');
