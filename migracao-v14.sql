UPDATE ticket_fields SET label = 'Abertura do chamado' WHERE id = 'entrada_equipamento';
INSERT OR IGNORE INTO ticket_fields (id, label, kind, required, position, options_json) VALUES ('anexo_chamado', 'Anexo (imagem ou PDF)', 'attachment', 0, 1014, '{"list": [], "free": false}');
