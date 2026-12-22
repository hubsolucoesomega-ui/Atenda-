-- v27: e-mail "Responder para" (o sistema também cria esta coluna sozinho ao salvar a configuração; se der "duplicate column", já está feito).
ALTER TABLE email_config ADD COLUMN reply_to TEXT NOT NULL DEFAULT '';
