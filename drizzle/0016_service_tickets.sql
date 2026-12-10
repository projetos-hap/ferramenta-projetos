CREATE TABLE `service_tickets` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`code` text NOT NULL,
	`ticket_code` text DEFAULT '' NOT NULL,
	`theme` text NOT NULL,
	`requester` text DEFAULT '' NOT NULL,
	`occurred_at` text,
	`systems` text DEFAULT '' NOT NULL,
	`priority` integer,
	`status` text NOT NULL,
	`owner` text DEFAULT '' NOT NULL,
	`opened_at` text,
	`due_at` text,
	`observations` text DEFAULT '' NOT NULL,
	`blockers` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_service_tickets_code` ON `service_tickets` (`code`);--> statement-breakpoint
CREATE INDEX `idx_service_tickets_kind` ON `service_tickets` (`kind`,`status`);--> statement-breakpoint
CREATE TABLE `ticket_updates` (
	`id` text PRIMARY KEY NOT NULL,
	`ticket_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`owner` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`start_date` text,
	`end_date` text,
	`notes` text DEFAULT '' NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_ticket_updates_ticket` ON `ticket_updates` (`ticket_id`,`position`);--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('9f57c192-51d3-4e1b-8a3d-0c46a9f25325', 'incidents', 'Backlog', 0, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('46114aa0-6535-4d85-b0a3-ef4572063c80', 'incidents', 'Em fila de dev', 1, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('39f99573-84de-44da-84e8-b5eaae9e6d56', 'incidents', 'Em desenvolvimento', 2, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('3896f13c-365b-45f4-9314-d473173a8db3', 'incidents', 'Em fila de testes QA', 3, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('57f7da2e-becd-4ca3-b808-887aa66286cd', 'incidents', 'Em teste QA', 4, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('dd1f2764-879d-4cc5-ba6b-26f461d04744', 'incidents', 'Aguardando homologação', 5, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('962cb954-00a7-40eb-993d-6af9fe27dd86', 'incidents', 'Aguardando publicação', 6, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('f254cc30-b0b1-4584-ab48-4b70c5e55870', 'incidents', 'Concluído', 7, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('8d98accb-1750-4e8d-96cc-89826f973691', 'incidents', 'Cancelado', 8, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('5d22980e-f352-44b5-9fd9-ef57cf543e65', 'requests', 'Backlog', 0, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('2d2043d9-d8fa-4c71-b15a-af0fd12e1aa5', 'requests', 'Em fila de dev', 1, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('31798900-e4c8-4d25-842b-bcca97d0dc4a', 'requests', 'Em desenvolvimento', 2, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('b388cbc8-0df3-46d1-9010-f865de4a0ade', 'requests', 'Em fila de testes QA', 3, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('26535235-5267-4cc3-b385-e517dbe328d2', 'requests', 'Em teste QA', 4, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('ca13997b-a266-4bf1-9c8a-c316532b9cb2', 'requests', 'Aguardando homologação', 5, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('52c40ac8-d033-4f57-bf97-4e5a3daedb6c', 'requests', 'Aguardando publicação', 6, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('37b79f80-a343-487d-96ca-d27d94519eb1', 'requests', 'Concluído', 7, 1787167864864);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('31ef2b7a-7457-4d33-bb63-511873427850', 'requests', 'Cancelado', 8, 1787167864864);
