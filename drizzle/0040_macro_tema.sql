-- Versão X: o que estava classificado como Agrupamento passa para o novo campo
-- Macro-tema, e o Agrupamento fica livre para o novo significado.
--
-- "Sem Agrupamento" e "Não informado" não são classificação — eram só a
-- ausência escrita por extenso — e não viram Macro-tema.
--
-- O valor antigo fica guardado no próprio registro (antesDaVersaoX). É isso que
-- permite voltar à versão anterior exatamente como estava. Registros que já
-- têm essa marca não são tocados de novo.
UPDATE project_records
SET data = json_set(
  json_set(
    json_set(
      json_set(
        CASE WHEN json_type(COALESCE(data, '{}'), '$.details') = 'object'
          THEN json_set(COALESCE(data, '{}'), '$.details.grouping', '')
          ELSE COALESCE(data, '{}') END,
        '$.antesDaVersaoX',
        json_object(
          'theme', json_extract(COALESCE(data, '{}'), '$.theme'),
          'grouping', json_extract(COALESCE(data, '{}'), '$.grouping'),
          'detailsGrouping', json_extract(COALESCE(data, '{}'), '$.details.grouping')
        )
      ),
      '$.macroTheme',
      CASE
        WHEN TRIM(COALESCE(json_extract(data, '$.grouping'), '')) <> ''
          AND LOWER(TRIM(json_extract(data, '$.grouping'))) NOT IN ('sem agrupamento', 'não informado', 'nao informado')
          THEN TRIM(json_extract(data, '$.grouping'))
        WHEN TRIM(COALESCE(json_extract(data, '$.theme'), '')) <> ''
          AND LOWER(TRIM(json_extract(data, '$.theme'))) NOT IN ('sem agrupamento', 'não informado', 'nao informado')
          THEN TRIM(json_extract(data, '$.theme'))
        ELSE ''
      END
    ),
    '$.grouping', ''
  ),
  '$.theme', ''
)
WHERE json_extract(COALESCE(data, '{}'), '$.antesDaVersaoX') IS NULL;
