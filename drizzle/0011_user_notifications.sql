CREATE TABLE `user_notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`recipient_email` text NOT NULL,
	`actor_name` text NOT NULL,
	`type` text NOT NULL,
	`message` text NOT NULL,
	`target` text,
	`created_at` integer NOT NULL,
	`read_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_user_notifications_recipient` ON `user_notifications` (`recipient_email`,`created_at`);
