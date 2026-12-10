-- Regras de Negocio: o banco de conhecimento do time.
-- Nao e uma demanda que anda, e uma consulta que precisa estar certa — por isso
-- nao tem status, responsavel, progresso nem prazo. O que importa e o que a
-- regra determina, em que tela ela vale e desde quando.
-- rules e attentions sao listas: entram uma a uma e a ordem importa, entao
-- ficam como JSON, do mesmo jeito que as entregas do projeto.
CREATE TABLE `business_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`theme` text NOT NULL,
	`screen_system` text DEFAULT '' NOT NULL,
	`context` text DEFAULT '' NOT NULL,
	`rules` text DEFAULT '[]' NOT NULL,
	`attentions` text DEFAULT '[]' NOT NULL,
	`implemented_at` text,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_business_rules_code` ON `business_rules` (`code`);
