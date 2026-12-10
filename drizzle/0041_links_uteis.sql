-- Links uteis: os enderecos que o time abre todo dia, num lugar so.
-- So titulo, endereco e uma descricao opcional — e uma lista de consulta,
-- nao uma demanda que anda.
CREATE TABLE IF NOT EXISTS `useful_links` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
