-- Os campos livres (Observacoes, Impedimentos, Pontos criticos, Proximos
-- passos, Riscos, Plano de execucao) deixam de ser uma caixa de texto que
-- alguem sobrescreve e passam a ser historico: cada texto salvo e um comentario
-- com autor, data e hora. Editar mantem o comentario e registra quem editou e
-- quando — nada e sobrescrito em silencio.
-- Uma tabela so para todos os espacos: o par (espaco, registro, campo) diz a
-- que caixa de texto o comentario pertence.
CREATE TABLE `comentarios` (
	`id` text PRIMARY KEY NOT NULL,
	`espaco` text NOT NULL,
	`registro` text NOT NULL,
	`campo` text NOT NULL,
	`texto` text NOT NULL,
	`autor_id` text DEFAULT '' NOT NULL,
	`autor_nome` text DEFAULT '' NOT NULL,
	`criado_em` integer NOT NULL,
	`editado_em` integer,
	`editor_id` text,
	`editor_nome` text
);
--> statement-breakpoint
CREATE INDEX `idx_comentarios_alvo` ON `comentarios` (`espaco`,`registro`,`campo`,`criado_em`);
