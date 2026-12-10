-- Evidencia do card: uma imagem por registro, guardada em base64.
-- purge_after e a data em que ela some sozinha: 7 dias depois de o card ser
-- concluido. Fica nula enquanto o card nao esta concluido.
CREATE TABLE `card_evidences` (
	`id` text PRIMARY KEY NOT NULL,
	`space` text NOT NULL,
	`record_id` text NOT NULL,
	`filename` text DEFAULT '' NOT NULL,
	`mime` text NOT NULL,
	`bytes` integer DEFAULT 0 NOT NULL,
	`content` text NOT NULL,
	`purge_after` integer,
	`created_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_card_evidences_alvo` ON `card_evidences` (`space`,`record_id`);--> statement-breakpoint
CREATE INDEX `idx_card_evidences_purga` ON `card_evidences` (`purge_after`);
