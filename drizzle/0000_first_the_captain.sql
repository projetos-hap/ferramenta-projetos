CREATE TABLE `access_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_user_id` text NOT NULL,
	`target_user_id` text,
	`action` text NOT NULL,
	`occurred_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_access_audit_actor_occurred_at` ON `access_audit` (`actor_user_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `portal_users` (
	`id` text PRIMARY KEY NOT NULL,
	`platform_user_id` text NOT NULL,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`role` text DEFAULT 'USER' NOT NULL,
	`requested_at` integer NOT NULL,
	`reviewed_at` integer,
	`reviewed_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_portal_users_platform_user_id` ON `portal_users` (`platform_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_portal_users_email` ON `portal_users` (`email`);--> statement-breakpoint
CREATE INDEX `idx_portal_users_status_requested_at` ON `portal_users` (`status`,`requested_at`);