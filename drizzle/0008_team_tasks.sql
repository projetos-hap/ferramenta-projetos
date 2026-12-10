CREATE TABLE `team_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`owner` text DEFAULT '' NOT NULL,
	`priority` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'Backlog de Ideação' NOT NULL,
	`project_id` text,
	`planned_start` text,
	`actual_start` text,
	`planned_end` text,
	`actual_end` text,
	`deliveries` text DEFAULT '' NOT NULL,
	`observations` text DEFAULT '' NOT NULL,
	`risks` text DEFAULT '' NOT NULL,
	`blockers` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_team_tasks_code` ON `team_tasks` (`code`);--> statement-breakpoint
CREATE INDEX `idx_team_tasks_status` ON `team_tasks` (`status`);--> statement-breakpoint
CREATE INDEX `idx_team_tasks_project` ON `team_tasks` (`project_id`);
