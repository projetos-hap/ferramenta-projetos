-- O que ja esta escrito nos campos livres vira o primeiro comentario de cada
-- um, com a data da ultima atualizacao do registro e quem a fez. Sem isto, a
-- mudanca para historico apagaria da tela tudo o que a equipe ja escreveu.
-- O NOT EXISTS deixa o comando repetivel sem duplicar nada.
-- Em service_tickets o kind e singular ('incident'/'request') e a tela usa o
-- plural, entao a conversao acontece aqui.
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'tasks', t.code, 'observations', t.observations, COALESCE(t.updated_by,''), COALESCE(u.display_name,''), t.updated_at
FROM `team_tasks` t LEFT JOIN `portal_users` u ON (u.platform_user_id = t.updated_by OR u.id = t.updated_by)
WHERE trim(COALESCE(t.observations,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='tasks' AND c.registro=t.code AND c.campo='observations');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'tasks', t.code, 'blockers', t.blockers, COALESCE(t.updated_by,''), COALESCE(u.display_name,''), t.updated_at
FROM `team_tasks` t LEFT JOIN `portal_users` u ON (u.platform_user_id = t.updated_by OR u.id = t.updated_by)
WHERE trim(COALESCE(t.blockers,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='tasks' AND c.registro=t.code AND c.campo='blockers');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'critical', t.code, 'observations', t.observations, COALESCE(t.updated_by,''), COALESCE(u.display_name,''), t.updated_at
FROM `critical_topics` t LEFT JOIN `portal_users` u ON (u.platform_user_id = t.updated_by OR u.id = t.updated_by)
WHERE trim(COALESCE(t.observations,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='critical' AND c.registro=t.code AND c.campo='observations');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'critical', t.code, 'criticalPoints', t.critical_points, COALESCE(t.updated_by,''), COALESCE(u.display_name,''), t.updated_at
FROM `critical_topics` t LEFT JOIN `portal_users` u ON (u.platform_user_id = t.updated_by OR u.id = t.updated_by)
WHERE trim(COALESCE(t.critical_points,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='critical' AND c.registro=t.code AND c.campo='criticalPoints');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), CASE s.kind WHEN 'incident' THEN 'incidents' ELSE 'requests' END, s.code, 'observations', s.observations, COALESCE(s.updated_by,''), COALESCE(u.display_name,''), s.updated_at
FROM `service_tickets` s LEFT JOIN `portal_users` u ON (u.platform_user_id = s.updated_by OR u.id = s.updated_by)
WHERE trim(COALESCE(s.observations,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.registro=s.code AND c.campo='observations');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), CASE s.kind WHEN 'incident' THEN 'incidents' ELSE 'requests' END, s.code, 'blockers', s.blockers, COALESCE(s.updated_by,''), COALESCE(u.display_name,''), s.updated_at
FROM `service_tickets` s LEFT JOIN `portal_users` u ON (u.platform_user_id = s.updated_by OR u.id = s.updated_by)
WHERE trim(COALESCE(s.blockers,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.registro=s.code AND c.campo='blockers');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), CASE s.kind WHEN 'incident' THEN 'incidents' ELSE 'requests' END, s.code, 'nextActivities', s.next_activities, COALESCE(s.updated_by,''), COALESCE(u.display_name,''), s.updated_at
FROM `service_tickets` s LEFT JOIN `portal_users` u ON (u.platform_user_id = s.updated_by OR u.id = s.updated_by)
WHERE trim(COALESCE(s.next_activities,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.registro=s.code AND c.campo='nextActivities');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'projects', p.code, 'executionPlan', r.execution_plan, COALESCE(r.updated_by,''), COALESCE(u.display_name,''), r.updated_at
FROM `project_status_reports` r JOIN `project_records` p ON p.id = r.project_id LEFT JOIN `portal_users` u ON (u.platform_user_id = r.updated_by OR u.id = r.updated_by)
WHERE trim(COALESCE(r.execution_plan,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='projects' AND c.registro=p.code AND c.campo='executionPlan');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'projects', p.code, 'risks', r.risks, COALESCE(r.updated_by,''), COALESCE(u.display_name,''), r.updated_at
FROM `project_status_reports` r JOIN `project_records` p ON p.id = r.project_id LEFT JOIN `portal_users` u ON (u.platform_user_id = r.updated_by OR u.id = r.updated_by)
WHERE trim(COALESCE(r.risks,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='projects' AND c.registro=p.code AND c.campo='risks');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'projects', p.code, 'nextActivities', r.next_activities, COALESCE(r.updated_by,''), COALESCE(u.display_name,''), r.updated_at
FROM `project_status_reports` r JOIN `project_records` p ON p.id = r.project_id LEFT JOIN `portal_users` u ON (u.platform_user_id = r.updated_by OR u.id = r.updated_by)
WHERE trim(COALESCE(r.next_activities,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='projects' AND c.registro=p.code AND c.campo='nextActivities');
--> statement-breakpoint
INSERT INTO `comentarios` (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em)
SELECT lower(hex(randomblob(16))), 'projects', p.code, 'observations', r.observations, COALESCE(r.updated_by,''), COALESCE(u.display_name,''), r.updated_at
FROM `project_status_reports` r JOIN `project_records` p ON p.id = r.project_id LEFT JOIN `portal_users` u ON (u.platform_user_id = r.updated_by OR u.id = r.updated_by)
WHERE trim(COALESCE(r.observations,'')) <> ''
  AND NOT EXISTS (SELECT 1 FROM `comentarios` c WHERE c.espaco='projects' AND c.registro=p.code AND c.campo='observations');
