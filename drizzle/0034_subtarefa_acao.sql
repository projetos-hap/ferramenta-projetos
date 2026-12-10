-- Terceiro nivel das tarefas: Acoes.
-- Quando uma tarefa ja cadastrada e trazida para dentro de outra, ela vira
-- subtarefa e as subtarefas que ela tinha viram Acoes, penduradas nessa nova
-- subtarefa. E a mesma tabela: linha com parent_subtask_id nulo e subtarefa,
-- linha com parent_subtask_id preenchido e Acao. Assim a Acao mantem status,
-- responsavel e datas que ja tinha, sem copiar nada para outro lugar.
-- So as subtarefas (parent nulo) contam no progresso da tarefa.
ALTER TABLE `team_subtasks` ADD `parent_subtask_id` text;
--> statement-breakpoint
CREATE INDEX `idx_team_subtasks_parent` ON `team_subtasks` (`parent_subtask_id`,`position`);
