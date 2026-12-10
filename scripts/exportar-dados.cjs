// Copia os DADOS das quatro ferramentas (bancos D1 no Cloudflare) para um unico arquivo.
// Somente leitura: apenas comandos SELECT. Nao usa "d1 export", que tira o banco do ar enquanto roda.
// Uso: node scripts/exportar-dados.cjs "pasta de destino"
// O destino deve ficar FORA da Area de Trabalho do OneDrive, que tem link publico.
// Os arquivos enviados para assinatura (KV) nao entram: seguem a retencao de 14 dias.
// Senhas (hash e sal) ficam de fora de proposito: na recuperacao, cada pessoa cria uma senha nova.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const BANCOS = [
  { nome: 'site-creator-d1', id: '84ad8389-b00a-4a45-92d1-fb0544042eda' },
  { nome: 'acompanhe-demandas-db', id: 'd704b09a-de71-4685-a3fa-82e8d3ba376e' },
  { nome: 'consulta-agendas-db', id: '02de1667-1774-4b07-bb08-4fe3baf95468' },
  { nome: 'assinaturas-db', id: 'd0dfc175-0693-4d9b-83dd-4de94147b670' },
];
const COLUNAS_FORA = ['senha_hash', 'sal', 'password_hash', 'password_salt'];
// tabelas com imagens/anexos em texto: poucas linhas por consulta
const PAGINA_PEQUENA = ['card_evidences', 'user_photos', 'base'];

const destino = process.argv[2];
if (!destino || !fs.existsSync(destino)) { console.error('Informe uma pasta de destino que exista.'); process.exit(1); }

const wrangler = path.join(__dirname, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const trabalho = fs.mkdtempSync(path.join(os.tmpdir(), 'copia-dados-'));
const config = path.join(trabalho, 'wrangler.json');
fs.writeFileSync(config, JSON.stringify({
  name: 'copia-de-dados',
  compatibility_date: '2026-09-01',
  d1_databases: BANCOS.map((b, i) => ({ binding: 'B' + i, database_name: b.nome, database_id: b.id })),
}));

function consultar(banco, sql) {
  if (!/^select /i.test(sql)) throw new Error('somente leitura: ' + sql);
  let ultimo = '';
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const r = spawnSync(process.execPath, [wrangler, 'd1', 'execute', banco, '--remote', '--json', '--config', config, '--command', sql],
      { cwd: trabalho, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 180000 });
    const saida = r.stdout || '';
    if (r.status === 0 && saida.indexOf('[') >= 0) return JSON.parse(saida.slice(saida.indexOf('[')))[0].results;
    ultimo = [r.stderr, saida, r.error && String(r.error)].filter(Boolean).join(' | ').slice(-2000);
  }
  throw new Error('consulta falhou em ' + banco + ': ' + ultimo);
}

const aspas = (nome) => '"' + nome.split('"').join('""') + '"';

try {
  const copia = { geradoEm: new Date().toISOString(), semColunas: COLUNAS_FORA, bancos: {} };
  const resumo = [];
  for (const banco of BANCOS) {
    const tabelas = consultar(banco.nome, "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name");
    const conteudo = {};
    let linhasDoBanco = 0;
    for (const tabela of tabelas) {
      const colunas = consultar(banco.nome, "SELECT name FROM pragma_table_info('" + tabela.name + "')")
        .map((c) => c.name).filter((c) => !COLUNAS_FORA.includes(c));
      const pagina = PAGINA_PEQUENA.includes(tabela.name) ? 5 : 500;
      const linhas = [];
      for (let inicio = 0; ; inicio += pagina) {
        const parte = consultar(banco.nome, 'SELECT ' + colunas.map(aspas).join(', ') + ' FROM ' + aspas(tabela.name) + ' ORDER BY rowid LIMIT ' + pagina + ' OFFSET ' + inicio);
        linhas.push(...parte);
        if (parte.length < pagina) break;
      }
      const total = consultar(banco.nome, 'SELECT COUNT(*) AS n FROM ' + aspas(tabela.name))[0].n;
      // quem esta usando a ferramenta pode gravar durante a copia; menos linhas que o total e sinal de falha
      if (linhas.length < total - 5) throw new Error(tabela.name + ': copiadas ' + linhas.length + ' de ' + total);
      conteudo[tabela.name] = { esquema: tabela.sql, linhas };
      linhasDoBanco += linhas.length;
    }
    copia.bancos[banco.nome] = conteudo;
    resumo.push(banco.nome + ': ' + tabelas.length + ' tabelas, ' + linhasDoBanco + ' registros');
  }
  const hoje = new Date();
  const dois = (n) => String(n).padStart(2, '0');
  const arquivo = path.join(destino, 'dados-ferramentas-' + hoje.getFullYear() + '-' + dois(hoje.getMonth() + 1) + '-' + dois(hoje.getDate()) + '.json.gz');
  const provisorio = arquivo + '.parcial';
  fs.writeFileSync(provisorio, zlib.gzipSync(Buffer.from(JSON.stringify(copia), 'utf8')));
  JSON.parse(zlib.gunzipSync(fs.readFileSync(provisorio)).toString('utf8')); // confere se abre
  fs.renameSync(provisorio, arquivo);
  fs.rmSync(path.join(destino, 'ultimo-erro-dos-dados.txt'), { force: true });
  console.log(path.basename(arquivo) + ' | ' + resumo.join(' | '));
} catch (erro) {
  fs.writeFileSync(path.join(destino, 'ultimo-erro-dos-dados.txt'), new Date().toISOString() + String.fromCharCode(10) + erro.message);
  console.error('detalhes em ultimo-erro-dos-dados.txt');
  process.exitCode = 1;
} finally {
  fs.rmSync(trabalho, { recursive: true, force: true });
}
