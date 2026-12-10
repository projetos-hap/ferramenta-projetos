CREATE TABLE `notification_reads` (
	`id` text PRIMARY KEY NOT NULL,
	`activity_id` text NOT NULL,
	`platform_user_id` text NOT NULL,
	`read_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_notification_reads_activity_user` ON `notification_reads` (`activity_id`,`platform_user_id`);--> statement-breakpoint
CREATE TABLE `project_milestones` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`position` integer NOT NULL,
	`status` text DEFAULT 'Pendente' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_project_milestones_project_position` ON `project_milestones` (`project_id`,`position`);--> statement-breakpoint
CREATE TABLE `project_status_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`execution_plan` text DEFAULT '' NOT NULL,
	`risks` text DEFAULT '' NOT NULL,
	`next_activities` text DEFAULT '' NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_project_status_reports_project` ON `project_status_reports` (`project_id`);--> statement-breakpoint
CREATE TABLE `project_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`milestone_id` text,
	`title` text NOT NULL,
	`owner` text,
	`due_date` text,
	`status` text DEFAULT 'Pendente' NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_project_tasks_project_milestone` ON `project_tasks` (`project_id`,`milestone_id`);