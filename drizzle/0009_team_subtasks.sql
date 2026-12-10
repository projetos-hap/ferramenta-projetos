CREATE TABLE `team_subtasks` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`title` text NOT NULL,
	`priority` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'Pendente' NOT NULL,
	`owner` text DEFAULT '' NOT NULL,
	`planned_start` text,
	`actual_start` text,
	`planned_end` text,
	`actual_end` text,
	`data` text DEFAULT '{}' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_team_subtasks_task` ON `team_subtasks` (`task_id`,`position`);
