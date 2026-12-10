CREATE TABLE `board_statuses` (
	`id` text PRIMARY KEY NOT NULL,
	`board` text NOT NULL,
	`label` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_board_statuses` ON `board_statuses` (`board`,`label`);--> statement-breakpoint
CREATE INDEX `idx_board_statuses_board` ON `board_statuses` (`board`,`position`);--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('2296dc3c-f7da-4170-a486-67392234e7ff', 'tasks', 'Backlog de Ideação', 0, 1787073754599);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('329bf94c-296b-427a-8677-ef240080d48e', 'tasks', 'Em andamento', 1, 1787073754599);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('92f7dddb-eb6e-4b49-8ef8-19639fe4e8c9', 'tasks', 'Concluído', 2, 1787073754599);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('e6162502-5718-4fc7-9990-99501cb7bccf', 'tasks', 'Cancelado', 3, 1787073754599);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('42ec2a4c-5ea1-4d80-9d40-f217a3270891', 'tasks', 'Stand-by', 4, 1787073754599);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('0d899ac6-426e-4d32-9db1-b3bbe11c4eaa', 'critical', 'Há pendências', 0, 1787073754599);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('4e0cae3e-9279-4dbd-a0da-1bde4dad31b8', 'critical', 'Concluído', 1, 1787073754599);
--> statement-breakpoint
INSERT INTO board_statuses (id, board, label, position, created_at) VALUES ('46bcc9a1-9017-4937-91df-8bdb62ec392f', 'critical', 'Cancelado', 2, 1787073754599);
