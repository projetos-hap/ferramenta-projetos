-- Curtida em comentario. Uma linha por pessoa por comentario, com a chave
-- primaria composta garantindo que ninguem curta duas vezes — o botao alterna
-- entre curtir e descurtir sem precisar de conferencia na aplicacao.
-- O nome fica gravado junto: quem curtiu continua legivel mesmo que o perfil
-- seja renomeado ou desativado depois.
CREATE TABLE `comentario_curtidas` (
	`comentario_id` text NOT NULL,
	`usuario_id` text NOT NULL,
	`usuario_nome` text DEFAULT '' NOT NULL,
	`criado_em` integer NOT NULL,
	PRIMARY KEY (`comentario_id`, `usuario_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_curtidas_comentario` ON `comentario_curtidas` (`comentario_id`);
