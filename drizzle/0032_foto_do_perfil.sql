-- Foto de perfil de Proprietarios e Administradores.
-- Tabela propria, e nao coluna em portal_users: a listagem de usuarios e lida o
-- tempo todo e nao pode arrastar a imagem de todo mundo junto.
CREATE TABLE `user_photos` (
	`user_id` text PRIMARY KEY NOT NULL,
	`mime` text NOT NULL,
	`content` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL
);
