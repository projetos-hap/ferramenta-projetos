-- The portfolio starts this milestone model with a clean slate. Activities are
-- intentionally preserved and become unassigned until the administrator links
-- them to newly created milestones.
UPDATE `project_tasks` SET `milestone_id` = NULL WHERE `milestone_id` IS NOT NULL;
--> statement-breakpoint
DELETE FROM `project_milestones`;
--> statement-breakpoint
CREATE INDEX `idx_project_milestones_project_name` ON `project_milestones` (`project_id`,`name`);
