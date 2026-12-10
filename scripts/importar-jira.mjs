// Importa o espaço "Tarefas - Equipe Projetos" (TEP) do Jira para a plataforma.
// Lê dois arquivos JSON com os itens já coletados e carrega via API.
// Uso: node scripts/importar-jira.mjs <tarefas.json> <subtarefas.json> [--base URL] [--dry]
import fs from "node:fs";

const [, , tasksPath, subtasksPath, ...rest] = process.argv;
if (!tasksPath || !subtasksPath) {
  console.error("uso: node scripts/importar-jira.mjs <tarefas.json> <subtarefas.json> [--base URL] [--dry]");
  process.exit(1);
}
const baseIndex = rest.indexOf("--base");
const BASE = baseIndex >= 0 ? rest[baseIndex + 1] : "http://localhost:3000";
const DRY = rest.includes("--dry");

const HEADERS = {
  "content-type": "application/json",
  origin: BASE,
  "oai-authenticated-user-id": "dev-sheila.diogenes@hapvida.com.br",
  "oai-authenticated-user-email": "sheila.diogenes@hapvida.com.br",
};

// --- de/para ---
const STATUS_TAREFA = {
  "Backlog de Ideação": "Backlog de Ideação",
  "Tarefas pendentes": "Backlog de Ideação",
  "Em andamento": "Em andamento",
  "Concluído": "Concluído",
  "Cancelado": "Cancelado",
  "Stand-by": "Stand-by",
};
const STATUS_SUBTAREFA = {
  "Backlog de Ideação": "Pendente",
  "Tarefas pendentes": "Pendente",
  "Em andamento": "Em andamento",
  "Concluído": "Concluído",
  "Cancelado": "Cancelado",
};
const PRIORIDADE = { Highest: "Alta", High: "Alta", Medium: "Média", Low: "Baixa", Lowest: "Baixa" };
const PESSOAS = {
  ingridfn: "Ingrid Nunes",
  Sheila: "Sheila Dárcia Diógenes de Freitas",
  "Sheila Dárcia Diógenes de Freitas": "Sheila Dárcia Diógenes de Freitas",
};

const pessoa = nome => (nome ? [PESSOAS[nome] || nome] : []);
const data = valor => (valor ? String(valor).slice(0, 10) : "");

// Descrições costumam citar "LECOM 1.295.165"; usamos isso para vincular ao projeto.
function acharLecom(texto) {
  if (!texto) return null;
  const achado = String(texto).match(/LECOM\s*([\d][\d.\s]{5,})/i);
  return achado ? achado[1].trim().replace(/\s+$/, "") : null;
}

async function api(path, options) {
  const response = await fetch(BASE + path, { headers: HEADERS, ...options });
  const texto = await response.text();
  let corpo = {};
  try { corpo = JSON.parse(texto); } catch { /* resposta sem JSON */ }
  if (!response.ok) throw new Error(`${response.status} ${corpo.error || texto.slice(0, 120)}`);
  return corpo;
}

const norm = valor => String(valor || "").replace(/\D/g, "");

async function main() {
  const tarefas = JSON.parse(fs.readFileSync(tasksPath, "utf8"));
  const subtarefas = JSON.parse(fs.readFileSync(subtasksPath, "utf8"));

  const projetos = (await api("/api/projects")).items || [];
  const porLecom = new Map(projetos.filter(p => p.lecom && p.lecom !== "Não informado").map(p => [norm(p.lecom), p.id]));

  console.log(`Base: ${BASE}`);
  console.log(`Tarefas a importar: ${tarefas.length} | Subtarefas: ${subtarefas.length}`);
  if (DRY) console.log("(simulação — nada será gravado)\n");

  const criadas = new Map(); // TEP-x -> código na plataforma
  let vinculadas = 0, falhas = 0;

  for (const item of tarefas) {
    const lecom = acharLecom(item.description);
    const projectId = lecom ? porLecom.get(norm(lecom)) || "" : "";
    if (projectId) vinculadas++;
    const payload = {
      title: item.title,
      description: item.description || "",
      owners: pessoa(item.assignee),
      status: STATUS_TAREFA[item.status] || "Backlog de Ideação",
      projectId,
      plannedStart: data(item.start),
      actualStart: "",
      plannedEnd: data(item.duedate),
      actualEnd: data(item.resolutiondate),
    };
    if (DRY) { criadas.set(item.key, `DRY-${item.key}`); console.log(`  [${item.key}] ${payload.status.padEnd(20)} ${projectId ? "→ " + projectId : ""} ${payload.title.slice(0, 60)}`); continue; }
    try {
      await api("/api/team-tasks", { method: "POST", body: JSON.stringify(payload) });
      const lista = (await api("/api/team-tasks")).items || [];
      const nova = lista.find(t => t.title === item.title);
      if (nova) criadas.set(item.key, nova.id);
    } catch (erro) { falhas++; console.error(`  FALHOU ${item.key}: ${erro.message}`); }
  }

  let subCriadas = 0, subOrfas = 0;
  for (const sub of subtarefas) {
    const pai = sub.parent && criadas.get(sub.parent);
    if (!pai) { subOrfas++; if (DRY) console.log(`  [${sub.key}] SEM PAI (${sub.parent || "nenhum"}) — ${sub.title.slice(0, 50)}`); continue; }
    const payload = {
      title: sub.title,
      priority: PRIORIDADE[sub.priority] || "",
      status: STATUS_SUBTAREFA[sub.status] || "Pendente",
      owners: pessoa(sub.assignee),
      plannedStart: "", actualStart: "", plannedEnd: "",
      actualEnd: data(sub.resolutiondate),
    };
    if (DRY) { console.log(`  [${sub.key}] → ${sub.parent} | ${payload.status} | ${payload.title.slice(0, 50)}`); subCriadas++; continue; }
    try { await api(`/api/team-tasks/${encodeURIComponent(pai)}/subtasks`, { method: "POST", body: JSON.stringify(payload) }); subCriadas++; }
    catch (erro) { console.error(`  FALHOU ${sub.key}: ${erro.message}`); }
  }

  console.log(`\nTarefas criadas: ${DRY ? tarefas.length : criadas.size}${falhas ? ` | falhas: ${falhas}` : ""}`);
  console.log(`Vinculadas a projeto pelo LECOM: ${vinculadas}`);
  console.log(`Subtarefas criadas: ${subCriadas}${subOrfas ? ` | sem tarefa-mãe importada: ${subOrfas}` : ""}`);
}

main().catch(erro => { console.error(erro); process.exit(1); });
