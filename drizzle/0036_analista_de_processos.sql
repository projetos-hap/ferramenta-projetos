-- Perfil "Analista de Processos": ve so o espaco de Processos, e dentro dele so
-- os processos que a Proprietaria designou.
-- process_access guarda essa designacao: "ALL" para todos, uma lista JSON de
-- codigos para alguns, e vazio para nenhum. Vazio e o padrao de proposito —
-- quem acaba de receber o perfil nao enxerga nada ate ser designado.
ALTER TABLE `portal_users` ADD `process_access` text DEFAULT '' NOT NULL;
