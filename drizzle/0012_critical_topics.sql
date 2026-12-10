CREATE TABLE `critical_topics` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`subject` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`triggered_at` text,
	`requester` text DEFAULT '' NOT NULL,
	`areas` text DEFAULT '' NOT NULL,
	`priority` text DEFAULT 'Média' NOT NULL,
	`status` text DEFAULT 'Há pendências' NOT NULL,
	`observations` text DEFAULT '' NOT NULL,
	`critical_points` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_critical_topics_code` ON `critical_topics` (`code`);--> statement-breakpoint
CREATE INDEX `idx_critical_topics_status` ON `critical_topics` (`status`);--> statement-breakpoint
CREATE TABLE `critical_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_id` text NOT NULL,
	`title` text NOT NULL,
	`priority` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'Pendente' NOT NULL,
	`owner` text DEFAULT '' NOT NULL,
	`start_date` text,
	`due_date` text,
	`data` text DEFAULT '{}' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_critical_actions_topic` ON `critical_actions` (`topic_id`,`position`);
