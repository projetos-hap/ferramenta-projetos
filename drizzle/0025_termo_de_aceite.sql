-- Concluir um incidente exige a prova: ou o link do Termo de Aceite, ou a
-- justificativa de por que ele nao existe. O link ja tinha coluna; faltavam a
-- justificativa e a resposta da pergunta "Possui Termo de Aceite?".
ALTER TABLE `service_tickets` ADD `acceptance_waiver` text DEFAULT '' NOT NULL;
ALTER TABLE `service_tickets` ADD `has_acceptance` text DEFAULT '' NOT NULL;
