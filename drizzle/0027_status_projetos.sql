-- Backlog deixa de existir no espaco de Projetos.
-- 1) Quem ainda nao tem numero de LECOM passa a ser Backlog de Ideacao: e a
--    demanda que ainda nao foi trabalhada. O workflowStatus guardado no data
--    acompanha, senao o proximo salvamento pelo formulario desfaria a mudanca.
-- 2) O que sobra em Backlog vira Pendente.
-- updated_at nao e tocado de proposito: isto e arrumacao tecnica, nao edicao
-- de ninguem, e mexer nele bagunçaria a ordenacao por ultima modificacao.
UPDATE project_records
   SET status = 'Backlog de Ideação',
       data = CASE WHEN json_valid(data) THEN json_set(data, '$.workflowStatus', 'Backlog de Ideação') ELSE data END
 WHERE status = 'Backlog'
   AND kind <> 'journey'
   AND (lecom IS NULL OR TRIM(lecom) = '');
--> statement-breakpoint
UPDATE project_records SET status = 'Pendente' WHERE status = 'Backlog';
