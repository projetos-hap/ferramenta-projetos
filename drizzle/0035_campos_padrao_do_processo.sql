-- Observacoes, Pontos criticos e Proximos passos deixam de ser campos do
-- processo inteiro e passam a ser colunas da tabela: uma resposta por linha.
-- Os processos que ja existem ganham as tres colunas no fim, mantendo as que
-- ja tinham. O WHERE deixa o comando repetivel sem duplicar nada.
UPDATE `processes`
SET `columns` = json_insert(
      json_insert(
        json_insert(`columns`, '$[#]', json('{"id":"obs_padrao","title":"Observações","type":"texto","options":[]}')),
        '$[#]', json('{"id":"crit_padrao","title":"Pontos críticos","type":"texto","options":[]}')),
      '$[#]', json('{"id":"prox_padrao","title":"Próximos passos","type":"texto","options":[]}')),
    `updated_at` = `updated_at`
WHERE `columns` NOT LIKE '%"obs_padrao"%';
