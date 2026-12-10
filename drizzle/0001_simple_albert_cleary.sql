CREATE TABLE `access_events` (
	`id` text PRIMARY KEY NOT NULL,
	`platform_user_id` text,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`outcome` text NOT NULL,
	`occurred_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_access_events_occurred_at` ON `access_events` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `activity_log` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_user_id` text NOT NULL,
	`actor_name` text NOT NULL,
	`actor_email` text NOT NULL,
	`type` text NOT NULL,
	`message` text NOT NULL,
	`target` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_activity_log_created_at` ON `activity_log` (`created_at`);--> statement-breakpoint
CREATE TABLE `project_records` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`area` text NOT NULL,
	`status` text DEFAULT 'Backlog' NOT NULL,
	`type` text DEFAULT 'Projeto' NOT NULL,
	`lecom` text,
	`owner` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_project_records_code` ON `project_records` (`code`);--> statement-breakpoint
CREATE INDEX `idx_project_records_status_updated_at` ON `project_records` (`status`,`updated_at`);