ALTER TABLE `project_tasks` ADD `planned_start` text;
--> statement-breakpoint
ALTER TABLE `project_tasks` ADD `actual_start` text;
--> statement-breakpoint
ALTER TABLE `project_tasks` ADD `planned_end` text;
--> statement-breakpoint
ALTER TABLE `project_tasks` ADD `actual_end` text;
--> statement-breakpoint
ALTER TABLE `project_tasks` ADD `priority` text;
--> statement-breakpoint
ALTER TABLE `project_tasks` ADD `blockers` text;
--> statement-breakpoint
UPDATE `project_tasks` SET `status` = 'A iniciar' WHERE `status` = 'Pendente';
