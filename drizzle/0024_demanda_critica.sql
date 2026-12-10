-- Uma demanda marcada como critica ganha um assunto espelhado em Criticidades.
-- O vinculo mora nas duas pontas: o chamado guarda o id do assunto e o assunto
-- guarda de qual chamado veio, para as duas telas saberem uma da outra.
ALTER TABLE `service_tickets` ADD `critical_id` text;
ALTER TABLE `critical_topics` ADD `origin_ticket_id` text;
ALTER TABLE `critical_topics` ADD `origin_kind` text DEFAULT '' NOT NULL;
