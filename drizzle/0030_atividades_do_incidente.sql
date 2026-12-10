-- Homologacao e Em producao passam a existir em todo incidente ainda aberto.
-- Nao entram nos concluidos: o card ja terminou, e abrir duas pendencias nele
-- seria inventar trabalho que nao existe.
-- Cada titulo e conferido separadamente, entao a varredura pode rodar de novo
-- sem duplicar o que ja esta la.
-- service_tickets.updated_at nao e tocado de proposito: isto e arrumacao
-- tecnica, nao edicao de ninguem, e mexer nele bagunçaria a ordenacao por
-- ultima modificacao.
INSERT INTO ticket_updates (id, ticket_id, title, description, owner, status, start_date, end_date, notes, data, position, created_at, updated_at)
SELECT lower(hex(randomblob(16))), t.id, 'Homologação', '', '', 'Pendente', NULL, NULL, '', '{"owners":[]}',
       (SELECT COUNT(*) FROM ticket_updates u WHERE u.ticket_id = t.id),
       CAST(strftime('%s','now') AS INTEGER) * 1000,
       CAST(strftime('%s','now') AS INTEGER) * 1000
  FROM service_tickets t
 WHERE t.kind = 'incident'
   AND t.status <> 'Concluído'
   AND NOT EXISTS (
     SELECT 1 FROM ticket_updates u
      WHERE u.ticket_id = t.id
        AND LOWER(TRIM(u.title)) IN ('homologação', 'homologacao')
   );
--> statement-breakpoint
INSERT INTO ticket_updates (id, ticket_id, title, description, owner, status, start_date, end_date, notes, data, position, created_at, updated_at)
SELECT lower(hex(randomblob(16))), t.id, 'Em produção', '', '', 'Pendente', NULL, NULL, '', '{"owners":[]}',
       (SELECT COUNT(*) FROM ticket_updates u WHERE u.ticket_id = t.id),
       CAST(strftime('%s','now') AS INTEGER) * 1000,
       CAST(strftime('%s','now') AS INTEGER) * 1000
  FROM service_tickets t
 WHERE t.kind = 'incident'
   AND t.status <> 'Concluído'
   AND NOT EXISTS (
     SELECT 1 FROM ticket_updates u
      WHERE u.ticket_id = t.id
        AND LOWER(TRIM(u.title)) IN ('em produção', 'em producao')
   );
