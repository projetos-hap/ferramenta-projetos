// Sobe o wrangler dev dentro da pasta do projeto, com o banco local do
// rascunho. Producao nao e tocada em nenhum momento.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// A pasta do projeto é deduzida daqui (scripts/dev), então funciona em qualquer computador.
const PROJETO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Banco local de testes (cópia, nunca a produção). Fica fora do git (.gitignore).
// Relativo de propósito: o comando roda dentro da pasta do projeto, e um caminho
// completo (com espaços) seria partido pelo shell.
const ESTADO = ".estado-local";
// O build apaga dist/server inteiro, entao a config de teste e refeita aqui a
// cada partida em vez de ficar guardada la.
const conf = JSON.parse(fs.readFileSync(PROJETO + "/dist/server/wrangler.json", "utf8"));
delete conf.ai;   // Workers AI nao roda local e gastaria a cota da equipe
conf.vars = {};   // sem as vars, o cabecalho de identidade do proxy vale
fs.writeFileSync(PROJETO + "/dist/server/wrangler.dev.json", JSON.stringify(conf, null, 2));

const filho = spawn("npx.cmd", ["wrangler", "dev", "--config", "dist/server/wrangler.dev.json", "--persist-to", ESTADO, "--port", "3000"],
  { cwd: PROJETO, stdio: "inherit", shell: true, env: { ...process.env, CI: "1" } });
filho.on("exit", codigo => process.exit(codigo ?? 0));
