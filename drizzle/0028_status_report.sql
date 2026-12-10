-- Marcacao simples do chamado: entra no Status Report ou nao. Coluna propria,
-- e nao um campo dentro do JSON de "data", porque a sincronia com o espaco de
-- Criticidades reescreve esse JSON inteiro e apagaria a marcacao sem querer.
-- Registro antigo nasce sem marcacao, que e o mesmo que "Nao".
ALTER TABLE `service_tickets` ADD `status_report` text DEFAULT '' NOT NULL;
