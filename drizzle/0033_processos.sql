-- Processos: o unico espaco em que os campos nao vem prontos.
-- Quem cria o processo define os campos, e cada campo definido e uma COLUNA da
-- tabela; as respostas entram como LINHAS. Por isso columns e rows sao JSON: a
-- forma da tabela muda de processo para processo e nao cabe em colunas fixas.
-- A ordem dos dois arrays e a ordem que aparece na tela — arrastar coluna ou
-- linha e so reescrever o array.
CREATE TABLE `processes` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`columns` text DEFAULT '[]' NOT NULL,
	`rows` text DEFAULT '[]' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`criticals` text DEFAULT '' NOT NULL,
	`next_steps` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_processes_code` ON `processes` (`code`);
