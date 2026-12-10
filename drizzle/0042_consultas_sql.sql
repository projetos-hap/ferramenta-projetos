-- Consultas SQL: biblioteca de consultas do time, visível só para o perfil Proprietário.
-- query = o código; explanation = a memória de cálculo (explicação técnica).
CREATE TABLE IF NOT EXISTS `sql_queries` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`query` text NOT NULL,
	`explanation` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
