-- LECOM associado ao chamado. Nao tem relacao nenhuma com o LECOM dos projetos:
-- aquele mora em project_records.lecom, e unico por projeto e entra na mascara
-- de milhar da tela de Projetos. Este aqui e so um numero que o chamado carrega,
-- por isso colunas proprias e nome proprio.
ALTER TABLE `service_tickets` ADD `lecom_assoc` text DEFAULT '' NOT NULL;
ALTER TABLE `service_tickets` ADD `lecom_assoc_code` text DEFAULT '' NOT NULL;
