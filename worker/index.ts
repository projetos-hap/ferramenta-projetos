/** Private Portal API executed inside Sites. All authoritative data lives in D1. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { responder } from "./assistente";
import { activityStatuses, hojeNoBrasil, statusDaAtividade, statusParaGravar } from "./atividades";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  IMAGES: { input(stream: ReadableStream): { transform(options: Record<string, unknown>): { output(options: { format: string; quality: number }): Promise<{ response(): Response }> } } };
  AI?: { run(model: string, entrada: Record<string, unknown>): Promise<any> };
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
  ADMIN_EMAIL?: string;
  // Preenchidos só depois que o app do Cloudflare Access existir. Enquanto
  // ausentes, identity() segue confiando nos cabeçalhos oai-* (modo Sites /
  // dev local) — nada muda até esses dois valores serem configurados.
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}
interface ExecutionContext { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void; }

type Role = "OWNER" | "ADMIN" | "USER" | "CORPORATE" | "PROCESS_ANALYST";
type UserStatus = "PENDING" | "APPROVED" | "DENIED" | "DISABLED";
type Identity = { userId: string; email: string; name: string };
type StoredUser = { id: string; platform_user_id: string; email: string; display_name: string; status: UserStatus; role: Role; requested_at: number; process_access?: string };
type ProjectRow = { kind?: string; journey_id?: string | null; id: string; code: string; name: string; area: string; status: string; type: string; lecom: string | null; owner: string; description: string; data: string; attachments: string; created_at: number; updated_at: number };
type TeamTaskRow = { created_by?: string; updated_by?: string; journey_id?: string | null; journey_milestone?: string | null; id: string; code: string; title: string; description: string; owner: string; priority: string; status: string; project_id: string | null; planned_start: string | null; actual_start: string | null; planned_end: string | null; actual_end: string | null; deliveries: string; observations: string; risks: string; blockers: string; data: string; created_at: number; updated_at: number; project_name: string | null; project_code: string | null; project_lecom: string | null; milestone_id?: string | null; milestone_name?: string | null; sub_total?: number; sub_done?: number };

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const securityHeaders = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-frame-options": "SAMEORIGIN", "permissions-policy": "camera=(), microphone=(), geolocation=()", "content-security-policy": "default-src 'self'; img-src 'self' data:; connect-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'" };
const secure = (response: Response) => { const headers = new Headers(response.headers); Object.entries(securityHeaders).forEach(([key, value]) => headers.set(key, value)); return new Response(response.body, { status: response.status, statusText: response.statusText, headers }); };
const id = () => crypto.randomUUID();
const now = () => Date.now();
const statusLabels = new Set(["Backlog de Ideação", "Pendente", "Em Especificação", "Em Desenvolvimento", "Em teste QA", "Em piloto", "Em operação assistida", "Em Stand by", "Em Retomada", "Concluídos", "Cancelados"]);
/* O status do quadro vem do status do workflow. A comparação ignora acento e
   caixa porque a importação do Jira deixou grafias soltas ("APROVADO", "Em
   desenvolvimento"), e cada uma delas travava o salvamento do registro. */
const semAcentoStatus = (valor: unknown) => String(valor || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const MAPA_DO_WORKFLOW: Record<string, string> = {
  "backlog de ideacao": "Backlog de Ideação",
  "pendente": "Pendente",
  "aprovado": "Pendente",
  "revertido": "Pendente",
  "especificacao tecnica": "Em Especificação",
  "em especificacao tecnica": "Em Especificação",
  "em desenvolvimento": "Em Desenvolvimento",
  "em teste qa": "Em teste QA",
  "em piloto": "Em piloto",
  "em operacao assistida": "Em operação assistida",
  "em stand by": "Em Stand by",
  "stand by": "Em Stand by",
  "em retomada": "Em Retomada",
  "concluido": "Concluídos",
  "cancelado": "Cancelados",
};
const statusDoQuadro = (workflow: unknown) => MAPA_DO_WORKFLOW[semAcentoStatus(workflow)] || "";
type BoardName = "tasks" | "critical" | "incidents" | "requests";
async function boardStatusLabels(env: Env, board: BoardName) {
  const rows = await env.DB.prepare("SELECT label FROM board_statuses WHERE board = ?").bind(board).all<{ label: string }>();
  return new Set((rows.results || []).map(row => row.label));
}
const criticalPriorities = new Set(["Baixa", "Média", "Alta", "Urgente"]);
const actionStatuses = new Set(["Pendente", "Em andamento", "Concluído", "Cancelado"]);
// Vale para a tarefa e para a subtarefa, que sempre dividiram esta lista.
const teamTaskPriorities = new Set(["Baixa", "Média", "Alta", "Urgente"]);
const subtaskStatuses = new Set(["Pendente", "Em andamento", "Concluído", "Cancelado"]);
// Um ano digitado errado ("0026") passava direto e distorcia a linha do tempo
// do status report, que escala pela menor e pela maior data do projeto.
function checkDates(input: Record<string, unknown>, fields: string[]) {
  for (const field of fields) {
    const value = input[field];
    if (value === undefined || value === null || value === "") continue;
    const text = String(value).slice(0, 10);
    const year = Number(text.slice(0, 4));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || year < 2000 || year > 2100) throw new ApiError("Verifique as datas: o ano precisa estar entre 2000 e 2100.", 400);
  }
}
class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }

// Cache do módulo: evita buscar as chaves públicas do Access a cada requisição.
type AccessJwk = JsonWebKey & { kid?: string };
let accessCertsCache: { teamDomain: string; expiresAt: number; keys: AccessJwk[] } | null = null;

function base64UrlDecode(input: string): ArrayBuffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(input.length + ((4 - (input.length % 4)) % 4), "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

async function accessCerts(teamDomain: string): Promise<AccessJwk[]> {
  if (accessCertsCache && accessCertsCache.teamDomain === teamDomain && accessCertsCache.expiresAt > now()) return accessCertsCache.keys;
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) throw new ApiError("Não foi possível validar a sessão. Tente novamente.", 401);
  const body = await response.json() as { keys: AccessJwk[] };
  accessCertsCache = { teamDomain, expiresAt: now() + 60 * 60 * 1000, keys: body.keys };
  return body.keys;
}

// Confere a assinatura do JWT que o Cloudflare Access injeta depois de logar
// o usuário (SSO por e-mail corporativo). Só é chamada quando ACCESS_TEAM_DOMAIN
// e ACCESS_AUD estão configurados — ou seja, só depois que o app do Access
// existir de verdade. Documentação: developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
async function verifyAccessJwt(env: Env, token: string): Promise<Identity> {
  const teamDomain = env.ACCESS_TEAM_DOMAIN!, aud = env.ACCESS_AUD!;
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  if (!headerPart || !payloadPart || !signaturePart) throw new ApiError("Sessão inválida. Faça login novamente.", 401);
  let header: { kid?: string }, payload: { email?: string; sub?: string; aud?: string | string[]; exp?: number; iss?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerPart)));
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadPart)));
  } catch { throw new ApiError("Sessão inválida. Faça login novamente.", 401); }
  const keys = await accessCerts(teamDomain);
  const jwk = keys.find(key => key.kid === header.kid);
  if (!jwk) throw new ApiError("Sessão inválida. Faça login novamente.", 401);
  const cryptoKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, base64UrlDecode(signaturePart), new TextEncoder().encode(`${headerPart}.${payloadPart}`));
  if (!valid) throw new ApiError("Sessão inválida. Faça login novamente.", 401);
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audience.includes(aud)) throw new ApiError("Sessão inválida. Faça login novamente.", 401);
  if (!payload.iss || !payload.iss.includes(teamDomain)) throw new ApiError("Sessão inválida. Faça login novamente.", 401);
  if (!payload.exp || payload.exp * 1000 < now()) throw new ApiError("Sessão expirada. Faça login novamente.", 401);
  const email = payload.email?.toLowerCase();
  if (!email) throw new ApiError("Sessão inválida. Faça login novamente.", 401);
  if (!email.endsWith("@hapvida.com.br")) throw new ApiError("Somente contas corporativas Hapvida podem solicitar acesso.", 403);
  return { userId: payload.sub || email, email, name: email };
}

// O Access entrega o token tanto no cabeçalho Cf-Access-Jwt-Assertion quanto
// no cookie CF_Authorization; nem sempre os dois chegam da mesma forma até o
// Worker, então conferimos os dois (padrão recomendado pela própria Cloudflare).
function accessTokenFromRequest(request: Request): string | null {
  const header = request.headers.get("cf-access-jwt-assertion");
  if (header) return header;
  const cookie = request.headers.get("cookie");
  if (!cookie) return null;
  const match = cookie.split(";").map(part => part.trim()).find(part => part.startsWith("CF_Authorization="));
  return match ? decodeURIComponent(match.slice("CF_Authorization=".length)) : null;
}

async function identity(request: Request, env: Env): Promise<Identity> {
  // Modo publicado com Access configurado: exige o token assinado, nunca
  // confia em cabeçalho solto — é a única verificação de identidade real.
  if (env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD) {
    const token = accessTokenFromRequest(request);
    if (!token) throw new ApiError("Faça login para continuar.", 401);
    return verifyAccessJwt(env, token);
  }
  // Modo Sites / desenvolvimento local: a plataforma (ou o dev-proxy) injeta
  // a identidade diretamente. Sai de cena assim que ACCESS_* for configurado.
  const userId = request.headers.get("oai-authenticated-user-id");
  const email = request.headers.get("oai-authenticated-user-email")?.toLowerCase();
  if (!userId || !email) throw new ApiError("Faça login para continuar.", 401);
  if (!email.endsWith("@hapvida.com.br")) throw new ApiError("Somente contas corporativas Hapvida podem solicitar acesso.", 403);
  const encoded = request.headers.get("oai-authenticated-user-full-name");
  let name = email;
  try { if (encoded) name = decodeURIComponent(encoded); } catch { /* e-mail is a safe fallback */ }
  return { userId, email, name };
}
function sameOrigin(request: Request) { const origin = request.headers.get("origin"); if (origin && origin !== new URL(request.url).origin) throw new ApiError("Origem da solicitação não permitida.", 403); }
function publicRole(role: Role) { return role === "OWNER" ? "Proprietário" : role === "ADMIN" ? "Administrador" : role === "CORPORATE" ? "Corporativo" : role === "PROCESS_ANALYST" ? "Analista de Processos" : "Consultor"; }

// O que o Analista de Processos pode abrir: "ALL" e tudo, uma lista JSON de
// codigos e so aqueles, e vazio e nenhum — quem acabou de receber o perfil
// nao ve nada ate a Proprietaria escolher.
function processosLiberados(bruto: unknown): "ALL" | string[] {
  const texto = String(bruto || "").trim();
  if (texto === "ALL") return "ALL";
  try { const lista = JSON.parse(texto || "[]"); return Array.isArray(lista) ? lista.map(String).filter(Boolean) : []; }
  catch { return []; }
}
function publicStatus(status: UserStatus) { return ({ PENDING: "Pendente", APPROVED: "Ativo", DENIED: "Negado", DISABLED: "Desativado" })[status]; }

// Avisa as pessoas envolvidas. Recebe nomes (como digitados no cadastro) e
// só notifica quem tem conta ativa — e nunca quem fez a própria alteração.
async function notify(env: Env, actor: Identity, names: string[], type: string, message: string, target: string | null = null) {
  const limpos = [...new Set(names.map(nome => String(nome || "").trim()).filter(Boolean))];
  if (!limpos.length) return;
  const marcadores = limpos.map(() => "?").join(", ");
  const pessoas = await env.DB.prepare(`SELECT email, display_name FROM portal_users WHERE status = 'APPROVED' AND display_name IN (${marcadores})`).bind(...limpos).all<{ email: string; display_name: string }>();
  const destinos = (pessoas.results || []).map(pessoa => pessoa.email).filter(email => email !== actor.email);
  if (!destinos.length) return;
  // O Access não informa nome: usa o nome cadastrado na plataforma.
  const quem = await env.DB.prepare("SELECT display_name FROM portal_users WHERE email = ?").bind(actor.email).first<{ display_name: string }>();
  const assinatura = quem?.display_name || actor.name;
  const texto = message.replace(actor.name, assinatura);
  if (!destinos.length) return;
  const stamp = now();
  await env.DB.batch(destinos.map(email => env.DB.prepare("INSERT INTO user_notifications (id, recipient_email, actor_name, type, message, target, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id(), email, assinatura, type, texto, target, stamp)));
}

async function audit(env: Env, actor: string, action: string, target: string | null = null) {
  await env.DB.prepare("INSERT INTO access_audit (id, actor_user_id, target_user_id, action, occurred_at) VALUES (?, ?, ?, ?, ?)").bind(id(), actor, target, action, now()).run();
}
async function activity(env: Env, actor: Identity, type: string, message: string, target: string | null = null) {
  await env.DB.prepare("INSERT INTO activity_log (id, actor_user_id, actor_name, actor_email, type, message, target, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id(), actor.userId, actor.name, actor.email, type, message, target, now()).run();
}
// Cadastro de quem está usando, guardado por 30 s nesta instância do servidor:
// o banco fica nos EUA e reler o cadastro a cada pedido custava ~130 ms por
// clique. Toda gravação (POST/PUT/PATCH/DELETE) limpa a memória antes, então
// quem grava sempre passa pela conferência completa no banco.
const cadastrosGuardados = new Map<string, { record: StoredUser; ate: number }>();
function esquecerCadastros() { cadastrosGuardados.clear(); }
async function accessStatus(env: Env, actor: Identity) {
  const adminEmail = (env.ADMIN_EMAIL || "sheila.diogenes@hapvida.com.br").toLowerCase();
  const guardado = cadastrosGuardados.get(actor.userId);
  let record = guardado && guardado.ate > now() ? guardado.record : await env.DB.prepare("SELECT id, platform_user_id, email, display_name, status, role, requested_at, process_access FROM portal_users WHERE platform_user_id = ?").bind(actor.userId).first<StoredUser>();
  // O identificador da pessoa muda quando o provedor de login muda (era o
  // dev-proxy local, agora é o Cloudflare Access). O e-mail é o que permanece,
  // então reaproveitamos o cadastro existente em vez de tentar criar outro —
  // o que violaria o índice único de e-mail e derrubaria a requisição.
  if (!record) {
    const byEmail = await env.DB.prepare("SELECT id, platform_user_id, email, display_name, status, role, requested_at, process_access FROM portal_users WHERE email = ?").bind(actor.email).first<StoredUser>();
    if (byEmail) {
      // O Access não envia nome, só e-mail: preserva o nome já cadastrado.
      await env.DB.prepare("UPDATE portal_users SET platform_user_id = ? WHERE id = ?").bind(actor.userId, byEmail.id).run();
      record = { ...byEmail, platform_user_id: actor.userId };
    }
  }
  if (!record && actor.email === adminEmail) {
    const admin = { id: id(), platform_user_id: actor.userId, email: actor.email, display_name: actor.name, status: "APPROVED" as const, role: "ADMIN" as const, requested_at: now() };
    await env.DB.prepare("INSERT INTO portal_users (id, platform_user_id, email, display_name, status, role, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(admin.id, admin.platform_user_id, admin.email, admin.display_name, admin.status, admin.role, admin.requested_at).run();
    record = admin;
    await audit(env, actor.userId, "ADMIN_BOOTSTRAPPED", admin.id);
    await activity(env, actor, "ACCESS", "Administrador habilitado na plataforma.", "admin/users");
  }
  if (record) cadastrosGuardados.set(actor.userId, { record, ate: now() + 30_000 });
  const ativo = record?.status === "APPROVED";
  return {
    actor, record: record || null,
    admin: ativo && (record?.role === "ADMIN" || record?.role === "OWNER"),
    owner: ativo && record?.role === "OWNER",
    analista: ativo && record?.role === "PROCESS_ANALYST",
    processos: processosLiberados(record?.process_access),
  };
}
async function approved(env: Env, request: Request) {
  const state = await accessStatus(env, await identity(request, env));
  if (!state.record || state.record.status !== "APPROVED") throw new ApiError("Seu acesso ainda não foi aprovado.", 403);
  return state;
}
// A tela manda o código da jornada (PRJ-...), o banco guarda o id interno.
// Sem vínculo é o caso comum, então string vazia vira null sem reclamar.
async function resolverJornada(env: Env, valor: unknown, projetoAtual?: string): Promise<string | null> {
  const codigo = String(valor || "").trim();
  if (!codigo) return null;
  const jornada = await env.DB.prepare("SELECT id, kind FROM project_records WHERE code = ?").bind(codigo).first<{ id: string; kind: string }>();
  if (!jornada || jornada.kind !== "journey") throw new ApiError("Jornada não encontrada.", 400);
  if (projetoAtual && jornada.id === projetoAtual) throw new ApiError("Uma jornada não pode pertencer a si mesma.", 400);
  return jornada.id;
}

// Quais LECOMs a jornada reúne. Recebe códigos e refaz o vínculo inteiro:
// quem saiu da lista volta a ser projeto avulso, não é apagado.
// Jornada so fica "Concluídos" quando todos os LECOMs dela (cancelados nao
// contam) estao concluidos. Se nao estiverem, volta sozinha para "Em
// Desenvolvimento" (algum ja comecou ou terminou) ou "Pendente" (nenhum
// comecou). Confere todas as jornadas: roda depois de qualquer gravacao que
// possa desfazer uma conclusao, e o ajuste fica no historico com o motivo.
async function reconciliarJornadas(env: Env, ator: Identity) {
  const naoConta = "('Concluídos', 'Cancelados')";
  const naoComecou = "('Pendente', 'Backlog de Ideação', 'Backlog', 'Cancelados')";
  const afetadas = await env.DB.prepare(
    "SELECT j.id, j.code, j.name, CASE WHEN EXISTS (SELECT 1 FROM project_records p WHERE p.journey_id = j.id AND COALESCE(p.kind, 'project') <> 'journey' AND p.status NOT IN " + naoComecou + ") THEN 'Em Desenvolvimento' ELSE 'Pendente' END AS novo, " +
    "(SELECT COUNT(*) FROM project_records p WHERE p.journey_id = j.id AND COALESCE(p.kind, 'project') <> 'journey' AND p.status NOT IN " + naoConta + ") AS pendentes " +
    "FROM project_records j WHERE j.kind = 'journey' AND j.status = 'Concluídos' AND EXISTS (SELECT 1 FROM project_records p WHERE p.journey_id = j.id AND COALESCE(p.kind, 'project') <> 'journey' AND p.status NOT IN " + naoConta + ")"
  ).all<{ id: string; code: string; name: string; novo: string; pendentes: number }>();
  const ajustadas: { code: string; name: string; novo: string }[] = [];
  for (const jornada of afetadas.results) {
    await env.DB.prepare("UPDATE project_records SET status = ?, updated_at = ? WHERE id = ? AND status = 'Concluídos'").bind(jornada.novo, now(), jornada.id).run();
    await ajustarPrazoEvidencia(env, "projects", jornada.id, jornada.novo);
    await activity(env, ator, "PROJECT_STATUS", "Status da jornada " + jornada.name + " ajustado automaticamente para " + jornada.novo + ": " + Number(jornada.pendentes || 0) + " LECOM(s) ainda não concluído(s).", "projects/" + jornada.code);
    ajustadas.push({ code: jornada.code, name: jornada.name, novo: jornada.novo });
  }
  return ajustadas;
}
async function sincronizarLecoms(env: Env, jornadaId: string, bruto: unknown) {
  if (!Array.isArray(bruto)) return;
  const codigos = [...new Set(bruto.map(valor => String(valor || "").trim()).filter(Boolean))].slice(0, 300);
  await env.DB.prepare("UPDATE project_records SET journey_id = NULL WHERE journey_id = ?").bind(jornadaId).run();
  if (!codigos.length) return;
  const marcadores = codigos.map(() => "?").join(",");
  await env.DB.prepare(`UPDATE project_records SET journey_id = ? WHERE code IN (${marcadores}) AND kind <> 'journey'`).bind(jornadaId, ...codigos).run();
}

// Onde os responsáveis moram. As quatro primeiras guardam também uma cópia da
// lista no JSON do registro, e as duas últimas têm só a coluna.
const TABELAS_RESPONSAVEL: Array<{ nome: string; temData: boolean }> = [
  { nome: "project_records", temData: true },
  { nome: "team_tasks", temData: true },
  { nome: "critical_topics", temData: true },
  { nome: "service_tickets", temData: true },
  { nome: "project_tasks", temData: false },
  { nome: "team_subtasks", temData: false },
];
const nomesDe = (bruto: unknown) => String(bruto || "").split(",").map(parte => parte.trim()).filter(Boolean);

// Quantos registros cada pessoa tem, contando cada nome da lista.
async function contarResponsaveis(env: Env) {
  const total = new Map<string, number>();
  for (const tabela of TABELAS_RESPONSAVEL) {
    const linhas = await env.DB.prepare(`SELECT owner FROM ${tabela.nome}`).all<{ owner: string }>();
    for (const linha of linhas.results || []) {
      // Apara sempre: o espaço depois da vírgula é separador, não parte do
      // nome, e contá-lo criaria uma pessoa falsa a cada lista.
      for (const nome of nomesDe(linha.owner)) {
        total.set(nome, (total.get(nome) || 0) + 1);
      }
    }
  }
  return [...total.entries()]
    .map(([value, quantidade]) => ({ value, total: quantidade }))
    .sort((a, b) => a.value.localeCompare(b.value, "pt-BR"));
}

// Troca um nome por outro em todo lugar. A comparação ignora espaços nas
// pontas, então unificar também limpa a grafia com espaço sobrando.
async function unificarResponsavel(env: Env, de: string, para: string) {
  const alvo = de.trim(), novo = para.trim();
  let alterados = 0;
  for (const tabela of TABELAS_RESPONSAVEL) {
    const colunas = tabela.temData ? "id, owner, data" : "id, owner";
    const linhas = await env.DB.prepare(`SELECT ${colunas} FROM ${tabela.nome}`).all<any>();
    const comandos = [];
    for (const linha of linhas.results || []) {
      const lista = nomesDe(linha.owner);
      const trocada = [...new Set(lista.map(nome => (nome === alvo ? novo : nome)))];
      const donoNovo = trocada.join(", ");
      let dadosNovos: string | null = null;
      if (tabela.temData) {
        let extra: Record<string, any> = {};
        try { extra = JSON.parse(linha.data || "{}"); } catch { extra = {}; }
        if (Array.isArray(extra.owners)) {
          const antes = extra.owners.map(String);
          const depois = [...new Set(antes.map(nome => (String(nome).trim() === alvo ? novo : String(nome).trim())))];
          if (JSON.stringify(antes) !== JSON.stringify(depois)) { extra.owners = depois; dadosNovos = JSON.stringify(extra); }
        }
        if (typeof extra.owner === "string" && nomesDe(extra.owner).some(nome => nome === alvo)) {
          extra.owner = donoNovo;
          dadosNovos = JSON.stringify(extra);
        }
      }
      const donoMudou = donoNovo !== String(linha.owner || "");
      if (!donoMudou && !dadosNovos) continue;
      alterados++;
      comandos.push(dadosNovos
        ? env.DB.prepare(`UPDATE ${tabela.nome} SET owner = ?, data = ? WHERE id = ?`).bind(donoNovo, dadosNovos, linha.id)
        : env.DB.prepare(`UPDATE ${tabela.nome} SET owner = ? WHERE id = ?`).bind(donoNovo, linha.id));
    }
    if (comandos.length) await env.DB.batch(comandos);
  }
  return alterados;
}

// Quem editou por último. Registros antigos guardaram "dev-<e-mail>" em vez do
// id, e os importados não têm pessoa por trás — os dois casos são tratados.
async function autoresPorId(env: Env) {
  const linhas = await env.DB.prepare("SELECT platform_user_id, email, display_name FROM portal_users").all<{ platform_user_id: string; email: string; display_name: string }>();
  const mapa = new Map<string, string>();
  for (const linha of linhas.results || []) {
    if (linha.platform_user_id) mapa.set(linha.platform_user_id, linha.display_name);
    if (linha.email) mapa.set(linha.email.toLowerCase(), linha.display_name);
  }
  return mapa;
}
function nomeDoAutor(mapa: Map<string, string>, valor: unknown) {
  const bruto = String(valor || "").trim();
  if (!bruto) return "";
  if (bruto === "jira-import-snapshot") return "Importação inicial";
  const direto = mapa.get(bruto);
  if (direto) return direto;
  const email = (bruto.startsWith("dev-") ? bruto.slice(4) : bruto).toLowerCase();
  return mapa.get(email) || (email.includes("@") ? email : "");
}

// Carimba o card pai como modificado agora, por quem fez a mudança. Chamado
// sempre que um filho muda — sem isto, mexer numa atividade não contaria.
async function tocarRegistro(env: Env, tabela: "project_records" | "team_tasks" | "critical_topics" | "service_tickets", registroId: string, ator: Identity) {
  await env.DB.prepare(`UPDATE ${tabela} SET updated_at = ?, updated_by = ? WHERE id = ?`).bind(now(), ator.userId, registroId).run();
}

// Entradas de priorização. Aceita o formato novo e converte o antigo (um ano
// solto com uma lista de trimestres, sem etapa) para o mesmo formato.
function priorizacoesDe(extra: Record<string, any>) {
  const limpar = (item: any) => ({
    ano: String(item?.ano || item?.year || "").trim(),
    trimestre: String(item?.trimestre || item?.quarter || "").trim().toUpperCase(),
    etapa: String(item?.etapa || item?.stage || "").trim(),
    etapaOutra: String(item?.etapaOutra || item?.stageOther || "").trim(),
  });
  if (Array.isArray(extra?.priorizacoes)) {
    return extra.priorizacoes.map(limpar).filter((item: any) => item.trimestre || item.ano);
  }
  const trimestres = Array.isArray(extra?.quarters) ? extra.quarters
    : (Array.isArray(extra?.details?.quarters) ? extra.details.quarters : []);
  const ano = String(extra?.prioritizationYear || extra?.details?.prioritizationYear || "").trim();
  return trimestres.filter(Boolean).map((trimestre: any) => ({ ano, trimestre: String(trimestre).toUpperCase(), etapa: "", etapaOutra: "" }));
}

// O número do LECOM identifica a demanda no sistema de origem: dois registros
// com o mesmo número seriam o mesmo projeto cadastrado duas vezes.
async function conferirLecomUnico(env: Env, lecom: string | null, ignorarCodigo?: string) {
  const numero = String(lecom || "").trim();
  if (!numero) return;
  // Compara só os dígitos: "1.284.100" e "1284100" são o mesmo LECOM.
  const somenteDigitos = (valor: string) => valor.replace(/\D/g, "");
  const alvo = somenteDigitos(numero);
  if (!alvo) return;
  const linhas = await env.DB.prepare("SELECT code, name, lecom FROM project_records WHERE TRIM(COALESCE(lecom, '')) <> ''").all<{ code: string; name: string; lecom: string }>();
  const repetido = (linhas.results || []).find(linha => somenteDigitos(String(linha.lecom || "")) === alvo && linha.code !== ignorarCodigo);
  if (repetido) throw new ApiError(`O LECOM ${numero} já está cadastrado em "${repetido.name}" (${repetido.code}).`, 409);
}

function mapProject(row: ProjectRow) {
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(row.data || "{}"); } catch { /* data remains recoverable */ }
  let anexos: Array<{ title: string; url: string }> = [];
  try {
    const bruto = JSON.parse(row.attachments || "[]");
    // Aceita tanto o formato antigo (só a url em texto) quanto o novo.
    if (Array.isArray(bruto)) anexos = bruto.map(item => (typeof item === "string" ? { title: "", url: item } : { title: String(item?.title || ""), url: String(item?.url || "") })).filter(item => item.url);
  } catch { /* lista corrompida vira vazia */ }
  return { kind: row.kind || "project", journeyId: row.journey_id || null, createdAt: row.created_at, updatedAt: row.updated_at, attachments: anexos, id: row.code, name: row.name, theme: extra.theme || "Não informado", grouping: String(extra.grouping || "").trim(), macroTheme: String(extra.macroTheme || "").trim(), projectRole: row.type === "Projeto" ? String(extra.projectRole || "").trim() : "", area: row.area, secondaryAreas: Array.isArray(extra.secondaryAreas) ? extra.secondaryAreas.filter(Boolean).map(String) : [], status: row.status, rawStatus: row.status, owner: row.owner, owners: Array.isArray(extra.owners) && extra.owners.length ? extra.owners.filter(Boolean).map(String) : (row.owner ? [row.owner] : []), reporter: extra.reporter || row.owner, requester: extra.requester || extra.details?.requester || "", type: row.type, sac: extra.sac || "Não informado", squad: extra.squad || "Não informado", lecom: row.lecom || "Não informado", prioritized: extra.prioritized || extra.details?.prioritized || "", prioritizationYear: extra.prioritizationYear || extra.details?.prioritizationYear || "", priorizacoes: priorizacoesDe(extra), prioritizationYears: [...new Set(priorizacoesDe(extra).map((item: any) => item.ano).filter(Boolean))], quarters: [...new Set(priorizacoesDe(extra).map((item: any) => item.trimestre).filter(Boolean))].length ? [...new Set(priorizacoesDe(extra).map((item: any) => item.trimestre).filter(Boolean))] : (Array.isArray(extra.quarters) ? extra.quarters : (Array.isArray(extra.details?.quarters) ? extra.details.quarters : [])), progress: Number(extra.progress || 0), acceptance: { has: extra.hasAcceptance || (extra.acceptanceLink ? "Sim" : ""), link: extra.acceptanceLink || "", waiver: extra.acceptanceWaiver || "" }, description: row.description || "Sem descrição cadastrada.", tasks: extra.tasks || [], dates: { created: new Date(row.created_at).toISOString(), updated: new Date(row.updated_at).toISOString(), ...(extra.dates || {}) }, details: extra.details || {}, form: extra };
}

function mapTeamTask(row: TeamTaskRow, autores?: Map<string, string>) {
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(row.data || "{}"); } catch { /* data remains recoverable */ }
  const owners = Array.isArray(extra.owners) && extra.owners.length ? extra.owners.filter(Boolean).map(String) : (row.owner ? row.owner.split(",").map(part => part.trim()).filter(Boolean) : []);
  return {
    id: row.code, title: row.title, description: row.description || "", owner: row.owner || "", owners, createdByName: autores ? nomeDoAutor(autores, row.created_by) : "", createdAt: row.created_at, updatedAt: row.updated_at, journeyId: row.journey_id || null, journeyMilestone: row.journey_milestone || "",
    priority: row.priority || "", status: row.status,
    project: row.project_id ? { id: row.project_code, name: row.project_name, lecom: row.project_lecom } : null,
    milestone: row.milestone_id ? { id: row.milestone_id, name: row.milestone_name || "" } : null,
    dates: { plannedStart: row.planned_start || "", actualStart: row.actual_start || "", plannedEnd: row.planned_end || "", actualEnd: row.actual_end || "" },
    deliveries: row.deliveries || "", observations: row.observations || "", risks: row.risks || "", blockers: row.blockers || "",
    // Canceladas ficam fora da conta: não contam como pendência nem como entrega.
    progress: { total: Number(row.sub_total || 0), done: Number(row.sub_done || 0), percent: Number(row.sub_total || 0) ? Math.round(Number(row.sub_done || 0) * 100 / Number(row.sub_total)) : 0 },
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

type SubtaskRow = { parent_subtask_id?: string | null; depends_on?: string | null; id: string; task_id: string; title: string; priority: string; status: string; owner: string; planned_start: string | null; actual_start: string | null; planned_end: string | null; actual_end: string | null; data: string; position: number };

function mapSubtask(row: SubtaskRow) {
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(row.data || "{}"); } catch { /* data remains recoverable */ }
  const owners = Array.isArray(extra.owners) && extra.owners.length ? extra.owners.filter(Boolean).map(String) : (row.owner ? row.owner.split(",").map(part => part.trim()).filter(Boolean) : []);
  // O que a tarefa tinha e a subtarefa nao tem campo para guardar (descrição,
  // observações, riscos, impedimentos) viaja em data.notas e aparece na janela
  // de edição — guardar sem mostrar seria o mesmo que perder.
  return { id: row.id, parentId: row.parent_subtask_id || null, origem: extra.origem || null, notas: extra.notas || null, title: row.title, priority: row.priority || "", status: row.status, owner: row.owner || "", owners, dependsOn: row.depends_on || null, dates: { plannedStart: row.planned_start || "", actualStart: row.actual_start || "", plannedEnd: row.planned_end || "", actualEnd: row.actual_end || "" } };
}

// O quadro de tarefas tem status próprios, e a equipe pode criar outros; a
// subtarefa só conhece quatro. Os que existem dos dois lados atravessam iguais
// (Em andamento, Concluído, Cancelado) e todo o resto começa como Pendente.
const statusDeSubtarefa = (statusDaTarefa: string) => {
  const limpo = String(statusDaTarefa || "").trim();
  return subtaskStatuses.has(limpo) ? limpo : "Pendente";
};

function subtaskFields(input: Record<string, unknown>) {
  const title = String(input.title || "").trim();
  if (!title) throw new ApiError("Informe o título da subtarefa.", 400);
  const status = String(input.status || "Pendente");
  if (!subtaskStatuses.has(status)) throw new ApiError("Status da subtarefa inválido.", 400);
  const priority = String(input.priority || "").trim();
  if (priority && !teamTaskPriorities.has(priority)) throw new ApiError("Prioridade inválida.", 400);
  const owners = Array.isArray(input.owners) ? input.owners.map(String).map(value => value.trim()).filter(Boolean) : [];
  const date = (value: unknown) => { const text = String(value || "").trim(); return text ? text.slice(0, 10) : null; };
  return { title, status, priority, owner: owners.join(", "), dependsOn: String(input.dependsOn || "").trim() || null, plannedStart: date(input.plannedStart), actualStart: date(input.actualStart), plannedEnd: date(input.plannedEnd), actualEnd: date(input.actualEnd), data: JSON.stringify({ owners }) };
}

/* ---------- Comentários dos campos livres ----------
   Um comentário pertence a um campo de um registro de um espaço. A edição
   não substitui o comentário: ela guarda quem editou e quando, ao lado do
   autor original. */
type ComentarioRow = { id: string; espaco: string; registro: string; campo: string; texto: string; autor_id: string; autor_nome: string; criado_em: number; editado_em: number | null; editor_id: string | null; editor_nome: string | null };

type CurtidaRow = { comentario_id: string; usuario_id: string; usuario_nome: string };

/* Nomes tem espaco, entao procurar por regex daria ambiguidade: '@Ana Maria'
   casaria tambem com uma pessoa chamada 'Ana'. Em vez disso, comparo o texto
   com os nomes cadastrados, do mais longo para o mais curto, apagando o que
   ja casou — assim '@Ana Maria' avisa a Ana Maria e nao a Ana. */
async function mencionadosNoTexto(env: Env, texto: string) {
  const pessoas = await env.DB.prepare("SELECT display_name FROM portal_users WHERE status = 'APPROVED'").all<{ display_name: string }>();
  const nomes = (pessoas.results || [])
    .map((pessoa: { display_name: string }) => String(pessoa.display_name || "").trim())
    .filter(Boolean)
    .sort((a: string, b: string) => b.length - a.length);
  let sobra = String(texto || "");
  const achados: string[] = [];
  for (const nome of nomes) {
    const marca = "@" + nome;
    if (!sobra.includes(marca)) continue;
    achados.push(nome);
    sobra = sobra.split(marca).join(" ");
  }
  return achados;
}

// O nome sai do cadastro (pelo id); o nome gravado fica só como reserva, porque
// o login entrega o e-mail no lugar do nome.
function mapComentario(row: ComentarioRow, curtidas?: CurtidaRow[], nomes?: Map<string, string>) {
  return {
    id: row.id, campo: row.campo, texto: row.texto,
    autor: { id: row.autor_id || "", nome: (row.autor_id && nomes?.get(row.autor_id)) || row.autor_nome || "Alguém da equipe" },
    criadoEm: row.criado_em,
    editadoEm: row.editado_em || null,
    editadoPor: (row.editor_id && nomes?.get(row.editor_id)) || row.editor_nome || "",
    curtidas: (curtidas || []).map(curtida => ({ id: curtida.usuario_id, nome: (curtida.usuario_id && nomes?.get(curtida.usuario_id)) || curtida.usuario_nome || "Alguém da equipe" })),
  };
}

type CriticalRow = { id: string; code: string; subject: string; description: string; triggered_at: string | null; requester: string; owner: string; areas: string; priority: string; status: string; observations: string; critical_points: string; data: string; origin_ticket_id: string | null; origin_kind: string; created_at: number; updated_at: number; act_total?: number; act_done?: number; origin_code?: string | null; origin_ticket_code?: string | null };
type ActionRow = { id: string; topic_id: string; title: string; priority: string; status: string; owner: string; start_date: string | null; due_date: string | null; data: string; position: number };

function mapCritical(row: CriticalRow) {
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(row.data || "{}"); } catch { /* data remains recoverable */ }
  const areas = Array.isArray(extra.areas) && extra.areas.length ? extra.areas.filter(Boolean).map(String) : (row.areas ? row.areas.split(",").map(part => part.trim()).filter(Boolean) : []);
  const total = Number(row.act_total || 0), done = Number(row.act_done || 0);
  return {
    id: row.code, subject: row.subject, description: row.description || "", createdAt: row.created_at, updatedAt: row.updated_at,
    triggeredAt: row.triggered_at || "", requester: row.requester || "",
    owner: row.owner || "", owners: Array.isArray(extra.owners) && extra.owners.length ? extra.owners.filter(Boolean).map(String) : (row.owner ? row.owner.split(",").map(part => part.trim()).filter(Boolean) : []),
    areas, areasLabel: areas.join(", "),
    priority: row.priority, status: row.status,
    observations: row.observations || "", criticalPoints: row.critical_points || "",
    origin: row.origin_ticket_id ? { kind: row.origin_kind || "", code: row.origin_code || "", ticketCode: row.origin_ticket_code || "" } : null,
    // Ações canceladas ficam fora da conta, como nas subtarefas das tarefas.
    progress: { total, done, percent: total ? Math.round(done * 100 / total) : 0 },
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function mapAction(row: ActionRow) {
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(row.data || "{}"); } catch { /* data remains recoverable */ }
  const owners = Array.isArray(extra.owners) && extra.owners.length ? extra.owners.filter(Boolean).map(String) : (row.owner ? row.owner.split(",").map(part => part.trim()).filter(Boolean) : []);
  return { id: row.id, title: row.title, priority: row.priority || "", status: row.status, owner: row.owner || "", owners, dates: { startDate: row.start_date || "", dueDate: row.due_date || "" } };
}

const onlyDate = (value: unknown) => { const text = String(value || "").trim().slice(0, 10); if (!text) return null; const year = Number(text.slice(0, 4)); if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || year < 2000 || year > 2100) throw new ApiError("Verifique as datas: o ano precisa estar entre 2000 e 2100.", 400); return text; };
const linkSeguro = (value: unknown) => {
  const texto = String(value || "").trim();
  if (!texto) return "";
  let url: URL;
  try { url = new URL(texto); } catch { throw new ApiError("Informe um endereço válido, começando com https://", 400); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ApiError("O link precisa começar com http:// ou https://", 400);
  return texto.slice(0, 900);
};

type TicketRow = { id: string; kind: string; code: string; ticket_code: string; theme: string; description: string; requester: string; occurred_at: string | null; systems: string; priority: number | null; status: string; owner: string; opened_at: string | null; due_at: string | null; concluded_at: string | null; observations: string; blockers: string; acceptance_link: string; acceptance_waiver: string; has_acceptance: string; next_activities: string; status_report: string; lecom_assoc: string; lecom_assoc_code: string; data: string; critical_id: string | null; created_at: number; updated_at: number; up_total?: number; up_done?: number; critical_code?: string | null };
type UpdateRow = { id: string; ticket_id: string; title: string; description: string; owner: string; status: string; start_date: string | null; end_date: string | null; notes: string; data: string; position: number };

function mapTicket(row: TicketRow) {
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(row.data || "{}"); } catch { /* data remains recoverable */ }
  const owners = Array.isArray(extra.owners) && extra.owners.length ? extra.owners.filter(Boolean).map(String) : (row.owner ? row.owner.split(",").map(part => part.trim()).filter(Boolean) : []);
  const total = Number(row.up_total || 0), done = Number(row.up_done || 0);
  return {
    id: row.code, kind: row.kind, createdAt: row.created_at, updatedAt: row.updated_at, ticketCode: row.ticket_code || "", theme: row.theme, description: row.description || "",
    // Demanda crítica é o próprio vínculo: existindo o assunto espelhado, a
    // demanda é crítica. Sem coluna à parte, não há como os dois discordarem.
    isCritical: Boolean(row.critical_id), criticalCode: row.critical_code || "",
    // Registro anterior a marcacao nasce sem nada gravado, que e o mesmo
    // que "Nao" — a tela nunca recebe vazio nesse campo.
    statusReport: row.status_report === "Sim" ? "Sim" : "Não",
    // LECOM do chamado, guardado a parte do LECOM de project_records.
    lecomAssoc: { has: row.lecom_assoc === "Sim" ? "Sim" : "Não", code: row.lecom_assoc_code || "" },
    requester: row.requester || "", occurredAt: row.occurred_at || "", systems: row.systems || "",
    priority: row.priority == null ? "" : row.priority, status: row.status,
    owner: row.owner || "", owners,
    dates: { openedAt: row.opened_at || "", dueAt: row.due_at || "", concludedAt: row.concluded_at || "" },
    observations: row.observations || "", blockers: row.blockers || "", acceptanceLink: row.acceptance_link || "", nextActivities: row.next_activities || "",
    // Concluir exige uma das duas: o link do termo, ou a justificativa da
    // ausência dele. A tela precisa das duas para saber o que já foi dito.
    acceptance: { has: row.has_acceptance || (row.acceptance_link ? "Sim" : ""), link: row.acceptance_link || "", waiver: row.acceptance_waiver || "" },
    progress: { total, done, percent: total ? Math.round(done * 100 / total) : 0 },
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function mapUpdate(row: UpdateRow) {
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(row.data || "{}"); } catch { /* data remains recoverable */ }
  const owners = Array.isArray(extra.owners) && extra.owners.length ? extra.owners.filter(Boolean).map(String) : (row.owner ? row.owner.split(",").map(part => part.trim()).filter(Boolean) : []);
  return { id: row.id, title: row.title, description: row.description || "", status: row.status, owner: row.owner || "", owners, notes: row.notes || "", dates: { startDate: row.start_date || "", endDate: row.end_date || "" } };
}

// Só a atualização "Concluído" conta como avanço; "Cancelado" fica de fora,
// como nas subtarefas e ações. Status válidos vêm do quadro do espaço.
/* ---------- Termo de Aceite na conclusão ----------
   Concluir um incidente ou um projeto exige a prova: ou o link do Termo de
   Aceite, ou a justificativa de por que ele não existe. Quem só troca o
   status — na tela de detalhe, arrastando no kanban — não manda esses campos,
   então o que já está gravado vale como resposta e o bloqueio só aparece
   quando não há nem um nem outro. */
type TermoDeAceite = { possui: string; link: string; justificativa: string };

/* ---------- Status Report ----------
   Marcacao simples: o chamado entra no Status Report ou nao. Como no Termo
   de Aceite, quem salva so parte dos dados — trocar o status no detalhe,
   arrastar no kanban — nao manda o campo, e ai o que ja esta gravado vale.
   Sem isso, cada arrastada no quadro desmarcaria a demanda em silencio. */
/* ---------- LECOM associado ----------
   Um numero que o chamado carrega, sem relacao com o LECOM dos projetos:
   aquele e unico por projeto e tem tela e validacao proprias. Aqui a unica
   regra e a coerencia entre a resposta e o numero — dizer que existe LECOM
   sem informar qual deixaria a busca por numero sem nada para encontrar.
   Como no Termo de Aceite, payload sem os campos mantem o que ja esta gravado. */
type LecomAssociado = { has: string; code: string };
function lecomAssociadoDe(entrada: Record<string, unknown>, guardado: LecomAssociado): LecomAssociado {
  const veioNoPedido = Object.prototype.hasOwnProperty.call(entrada, "lecomAssoc") || Object.prototype.hasOwnProperty.call(entrada, "lecomAssocCode");
  if (!veioNoPedido) return { has: guardado.has === "Sim" ? "Sim" : "Não", code: guardado.code || "" };
  const marcado = entrada.lecomAssoc === true || String(entrada.lecomAssoc ?? "").trim().toLowerCase() === "sim";
  const codigo = String(entrada.lecomAssocCode ?? "").trim().slice(0, 60);
  if (marcado && !codigo) throw new ApiError("Informe o código do LECOM associado.", 400);
  return marcado ? { has: "Sim", code: codigo } : { has: "Não", code: "" };
}

function statusReportDe(entrada: Record<string, unknown>, guardado: string) {
  if (!Object.prototype.hasOwnProperty.call(entrada, "statusReport")) return guardado === "Sim" ? "Sim" : "Não";
  const valor = entrada.statusReport;
  return valor === true || String(valor ?? "").trim().toLowerCase() === "sim" ? "Sim" : "Não";
}

/* ---------- Evidência do card ----------
   Uma imagem por registro, guardada aqui mesmo em base64. Cada card concluído
   marca a evidência com um prazo: sete dias depois ela sai do banco sozinha.
   Voltando o status para aberto, o prazo é retirado — conclusão trocada por
   engano não pode custar a evidência. */
const DIAS_ATE_APAGAR = 7;
const TIPOS_DE_IMAGEM = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
// A imagem chega reduzida pelo navegador; o teto aqui é a rede de segurança.
const TETO_EVIDENCIA = 1_400_000;
// A foto de perfil e sempre um quadrado pequeno; nao precisa do mesmo teto.
const TETO_DA_FOTO = 400_000;
const TABELA_DO_ESPACO: Record<string, string> = {
  projects: "project_records",
  tasks: "team_tasks",
  incidents: "service_tickets",
  requests: "service_tickets",
  critical: "critical_topics",
};

// "Concluído" e "Concluídos": os espaços escrevem diferente a mesma coisa.
const cardConcluido = (status: string) => semAcentoQuadro(status).startsWith("concluid");
const prazoDeExpurgo = (status: string) => (cardConcluido(status) ? now() + DIAS_ATE_APAGAR * 86400000 : null);

// A varredura roda nas leituras: a plataforma é usada todo dia, e assim nenhuma
// evidência vencida chega a ser servida.
async function varrerEvidencias(env: Env) {
  await env.DB.prepare("DELETE FROM card_evidences WHERE purge_after IS NOT NULL AND purge_after <= ?").bind(now()).run();
}

// Chamada sempre que o status de um card muda.
async function ajustarPrazoEvidencia(env: Env, espaco: string, registroId: string, status: string) {
  await env.DB.prepare("UPDATE card_evidences SET purge_after = ? WHERE space = ? AND record_id = ?").bind(prazoDeExpurgo(status), espaco, registroId).run();
}

async function apagarEvidenciaDoRegistro(env: Env, registroId: string) {
  await env.DB.prepare("DELETE FROM card_evidences WHERE record_id = ?").bind(registroId).run();
}

async function registroDoEspaco(env: Env, espaco: string, codigo: string) {
  const tabela = TABELA_DO_ESPACO[espaco];
  if (!tabela) throw new ApiError("Espaço inválido.", 400);
  const linha = await env.DB.prepare(`SELECT id, status FROM ${tabela} WHERE code = ?`).bind(codigo).first<{ id: string; status: string }>();
  if (!linha) throw new ApiError("Registro não encontrado.", 404);
  return linha;
}

const bytesDeBase64 = (texto: string) => {
  const bruto = atob(texto);
  const saida = new Uint8Array(bruto.length);
  for (let i = 0; i < bruto.length; i += 1) saida[i] = bruto.charCodeAt(i);
  return saida;
};

function termoDeAceiteDe(entrada: Record<string, unknown>, guardado: TermoDeAceite): TermoDeAceite {
  const texto = (valor: unknown, atual: string) => (valor === undefined || valor === null ? atual : String(valor).trim());
  const link = texto(entrada.acceptanceLink, guardado.link);
  const justificativa = texto(entrada.acceptanceWaiver, guardado.justificativa).slice(0, 2000);
  let possui = texto(entrada.hasAcceptance, guardado.possui);
  // Registro antigo não tem a resposta gravada: quem manda é o que está preenchido.
  if (possui !== "Sim" && possui !== "Não") possui = link ? "Sim" : justificativa ? "Não" : "";
  return { possui, link: link ? linkSeguro(link) : "", justificativa };
}

function exigirTermoDeAceite(rotulo: string, termo: TermoDeAceite) {
  if (termo.possui === "Sim" && !termo.link) throw new ApiError(`Para concluir ${rotulo}, informe o link do Termo de Aceite.`, 400);
  if (termo.possui === "Não" && !termo.justificativa) throw new ApiError(`Para concluir ${rotulo}, escreva a justificativa da ausência do Termo de Aceite.`, 400);
  if (!termo.possui) throw new ApiError(`Para concluir ${rotulo}, informe o link do Termo de Aceite ou, se não houver termo, a justificativa da ausência dele.`, 400);
}

function ticketFields(input: Record<string, unknown>, validos: Set<string>) {
  const theme = String(input.theme || "").trim();
  if (!theme) throw new ApiError("Informe o tema central.", 400);
  if (!String(input.ticketCode || "").trim()) throw new ApiError("Informe o código.", 400);
  if (!String(input.requester || "").trim()) throw new ApiError("Informe o solicitante.", 400);
  if (!onlyDate(input.occurredAt)) throw new ApiError("Informe a data da ocorrência.", 400);
  const status = String(input.status || "");
  if (!validos.has(status)) throw new ApiError("Status inválido.", 400);
  if (status === "Concluído" && !onlyDate(input.concludedAt)) throw new ApiError("Informe a data de conclusão.", 400);
  const owners = Array.isArray(input.owners) ? input.owners.map(String).map(v => v.trim()).filter(Boolean) : String(input.owners || "").split(",").map(v => v.trim()).filter(Boolean);
  const prioridadeTexto = String(input.priority ?? "").trim();
  const priority = prioridadeTexto === "" ? null : Number(prioridadeTexto);
  if (priority !== null && (!Number.isInteger(priority) || priority < 0)) throw new ApiError("A priorização deve ser um número inteiro.", 400);
  return {
    theme,
    owners,
    ticketCode: String(input.ticketCode || "").trim().slice(0, 60),
    description: String(input.description || "").trim(),
    requester: String(input.requester || "").trim(),
    occurredAt: onlyDate(input.occurredAt),
    systems: String(input.systems || "").trim(),
    priority, status,
    owner: owners.join(", "),
    openedAt: onlyDate(input.openedAt),
    dueAt: onlyDate(input.dueAt),
    concludedAt: onlyDate(input.concludedAt),
    data: JSON.stringify({ owners }),
  };
}

const updateStatuses = new Set(["Pendente", "Em andamento", "Concluído", "Cancelado"]);

/* ---------- Atividades que todo incidente ja traz ----------
   As duas ultimas etapas da esteira valem para qualquer incidente, entao
   vem prontas: quem abre o card so preenche datas, responsavel e status.
   Isto e so do espaco de Incidentes — requisicao nao passa por elas. */
const ATIVIDADES_DO_INCIDENTE = ["Homologação", "Em produção"];
async function semearAtividadesDoIncidente(env: Env, ticketId: string) {
  const stamp = now();
  for (let i = 0; i < ATIVIDADES_DO_INCIDENTE.length; i++) {
    await env.DB.prepare("INSERT INTO ticket_updates (id, ticket_id, title, description, owner, status, start_date, end_date, notes, data, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id(), ticketId, ATIVIDADES_DO_INCIDENTE[i], "", "", "Pendente", null, null, "", JSON.stringify({ owners: [] }), i, stamp, stamp).run();
  }
}
function ticketUpdateFields(input: Record<string, unknown>) {
  const title = String(input.title || "").trim();
  if (!title) throw new ApiError("Informe a atualização.", 400);
  const status = String(input.status || "Pendente");
  if (!updateStatuses.has(status)) throw new ApiError("Status da atualização inválido.", 400);
  const owners = Array.isArray(input.owners) ? input.owners.map(String).map(v => v.trim()).filter(Boolean) : [];
  return { title, description: String(input.description || "").trim(), status, owner: owners.join(", "), startDate: onlyDate(input.startDate), endDate: onlyDate(input.endDate), notes: String(input.notes || "").trim(), data: JSON.stringify({ owners }) };
}

/* ---------- Regras de Negócio ----------
   O registro guarda o que a regra determina, em que tela ela vale e desde
   quando. Regras e pontos de atenção são listas — entram um a um, e a ordem
   em que foram escritos é a ordem em que precisam ser lidos. */
type BusinessRuleRow = { id: string; code: string; theme: string; screen_system: string; context: string; rules: string; attentions: string; implemented_at: string | null; data: string; created_at: number; updated_at: number; created_by: string; updated_by: string };

// A tela manda um array; aceitar também texto com quebras de linha faz o
// campo sobreviver a um colar de fora sem virar uma linha só.
const listaDeTextos = (bruto: unknown) => {
  const itens = Array.isArray(bruto) ? bruto : String(bruto ?? "").split(String.fromCharCode(10));
  return itens.map(item => String(item ?? "").trim()).filter(Boolean).slice(0, 200).map(item => item.slice(0, 4000));
};
const listaGuardada = (bruto: string) => {
  try { const lista = JSON.parse(bruto || "[]"); return Array.isArray(lista) ? lista.map(String) : []; }
  catch { return []; }
};

function mapBusinessRule(row: BusinessRuleRow) {
  return {
    id: row.code, theme: row.theme, system: row.screen_system || "", context: row.context || "",
    rules: listaGuardada(row.rules), attentions: listaGuardada(row.attentions),
    implementedAt: row.implemented_at || "",
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

// A tela de detalhe edita só as regras, ou só os pontos de atenção, ali no
// lugar onde eles aparecem. O que não vem no pedido continua como está
// gravado — sem isso, mexer numa lista apagaria o resto do cadastro.
function businessRuleFields(input: Record<string, unknown>, guardado?: BusinessRuleRow) {
  const veio = (chave: string) => Object.prototype.hasOwnProperty.call(input, chave);
  const theme = veio("theme") ? String(input.theme || "").trim() : String(guardado ? guardado.theme : "");
  if (!theme) throw new ApiError("Informe o tema da regra.", 400);
  return {
    theme: theme.slice(0, 300),
    system: veio("system") ? String(input.system || "").trim().slice(0, 300) : String(guardado ? guardado.screen_system : ""),
    context: veio("context") ? String(input.context || "").trim() : String(guardado ? guardado.context : ""),
    rules: veio("rules") ? JSON.stringify(listaDeTextos(input.rules)) : String(guardado ? guardado.rules : "[]"),
    attentions: veio("attentions") ? JSON.stringify(listaDeTextos(input.attentions)) : String(guardado ? guardado.attentions : "[]"),
    implementedAt: veio("implementedAt") ? onlyDate(input.implementedAt) : (guardado ? guardado.implemented_at : null),
  };
}


/* ---------- Links úteis ----------
   Os endereços que o time abre todo dia: título, endereço e, se precisar,
   uma descrição. */
type UsefulLinkRow = { id: string; title: string; url: string; description: string; created_at: number; updated_at: number; created_by: string; updated_by: string };

function mapUsefulLink(row: UsefulLinkRow) {
  return { id: row.id, title: row.title, url: row.url, description: row.description || "", createdAt: row.created_at, updatedAt: row.updated_at };
}

function usefulLinkFields(input: Record<string, unknown>) {
  const title = String(input.title || "").trim();
  if (!title) throw new ApiError("Informe o título do link.", 400);
  let endereco = String(input.url || "").trim();
  if (!endereco) throw new ApiError("Informe o endereço do link.", 400);
  // Quem cola "intranet.hapvida.com.br" sem o https:// também tem que funcionar.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(endereco)) endereco = "https://" + endereco;
  let analisado: URL;
  try { analisado = new URL(endereco); } catch { throw new ApiError("Esse endereço não parece um link válido.", 400); }
  // Só http e https: um "javascript:" guardado aqui viraria um clique perigoso.
  if (analisado.protocol !== "https:" && analisado.protocol !== "http:") throw new ApiError("O link precisa começar com http:// ou https://.", 400);
  return { title: title.slice(0, 200), url: analisado.href.slice(0, 2000), description: String(input.description || "").trim().slice(0, 2000) };
}


/* ---------- Processos ----------
   Único espaço em que os campos não vêm prontos: quem cria o processo define
   quais campos existem. Cada campo definido é uma COLUNA da tabela, e as
   respostas entram como LINHAS. Como a forma da tabela muda de processo para
   processo, colunas e linhas ficam em JSON — a ordem dos arrays é a ordem que
   aparece na tela, então arrastar é só reescrever o array. */
type ProcessRow = { id: string; code: string; name: string; summary: string; columns: string; rows: string; notes: string; criticals: string; next_steps: string; data: string; created_at: number; updated_at: number; created_by: string; updated_by: string };

// Os tipos de campo. "lista" recebe vários itens escritos à mão, um a um, como
// os responsáveis dos outros espaços; "pessoas" puxa gente da própria
// plataforma. Os dois guardam um array; o resto guarda texto.
const tiposDeCampo = new Set(["texto", "curto", "data", "numero", "lista", "menu", "pessoas", "simnao", "link"]);
const camposDeVarios = new Set(["lista", "pessoas"]);

const TETO_COLUNAS = 40, TETO_LINHAS = 500, TETO_CELULA = 4000, TETO_OPCOES = 60, TETO_ITENS = 60;
// D1 recusa linha grande demais. O corte é bem abaixo do limite dele, e o
// recado diz o que fazer em vez de só falhar.
const TETO_TABELA = 600_000;

const textoDaCelula = (bruto: unknown) => String(bruto ?? "").replace(/\r/g, "").trim().slice(0, TETO_CELULA);

// Um identificador de coluna vindo da tela só é aceito se for simples; qualquer
// outra coisa ganha um novo. É ele que amarra a célula à coluna.
const chaveDeColuna = (bruto: unknown) => {
  const limpo = String(bruto ?? "").trim();
  return /^[A-Za-z0-9_-]{1,40}$/.test(limpo) ? limpo : `c${id().slice(0, 10)}`;
};

function colunasDoProcesso(bruto: unknown) {
  const cruas = Array.isArray(bruto) ? bruto : [];
  const vistas = new Set<string>();
  const colunas: { id: string; title: string; type: string; options: string[] }[] = [];
  for (const item of cruas) {
    if (colunas.length >= TETO_COLUNAS) break;
    const campo = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    // Campo sem título não tem o que significar na tabela; a tela já não manda,
    // e aqui ele some em vez de virar uma coluna sem nome.
    const title = String(campo.title ?? "").trim().slice(0, 120);
    if (!title) continue;
    let chave = chaveDeColuna(campo.id);
    while (vistas.has(chave)) chave = `c${id().slice(0, 10)}`;
    vistas.add(chave);
    const type = tiposDeCampo.has(String(campo.type)) ? String(campo.type) : "curto";
    const options = type === "menu" ? listaDeTextos(campo.options).slice(0, TETO_OPCOES).map(opcao => opcao.slice(0, 200)) : [];
    if (type === "menu" && !options.length) throw new ApiError(`Informe as opções do menu suspenso "${title}".`, 400);
    colunas.push({ id: chave, title, type, options });
  }
  return colunas;
}

// A célula é guardada conforme o tipo da coluna: array nos campos de vários
// itens, texto no resto. Célula de coluna que não existe mais é descartada — é
// o que faz apagar uma coluna apagar junto o que estava embaixo dela.
function linhasDoProcesso(bruto: unknown, colunas: { id: string; type: string }[]) {
  const cruas = Array.isArray(bruto) ? bruto : [];
  const tipoPorChave = new Map(colunas.map(coluna => [coluna.id, coluna.type]));
  const vistas = new Set<string>();
  const linhas: { id: string; cells: Record<string, unknown> }[] = [];
  for (const item of cruas) {
    if (linhas.length >= TETO_LINHAS) break;
    const linha = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    let chave = chaveDeColuna(linha.id);
    while (vistas.has(chave)) chave = `c${id().slice(0, 10)}`;
    vistas.add(chave);
    const celulasCruas = (linha.cells && typeof linha.cells === "object" ? linha.cells : {}) as Record<string, unknown>;
    const cells: Record<string, unknown> = {};
    for (const [coluna, valor] of Object.entries(celulasCruas)) {
      const tipo = tipoPorChave.get(coluna);
      if (!tipo) continue;
      if (camposDeVarios.has(tipo)) {
        const itens = listaDeTextos(valor).slice(0, TETO_ITENS);
        if (itens.length) cells[coluna] = itens;
      } else {
        const texto = tipo === "data" ? (onlyDate(valor) || "") : textoDaCelula(valor);
        if (texto) cells[coluna] = texto;
      }
    }
    linhas.push({ id: chave, cells });
  }
  return linhas;
}

const jsonGuardado = (bruto: string) => {
  try { const valor = JSON.parse(bruto || "[]"); return Array.isArray(valor) ? valor : []; }
  catch { return []; }
};

function mapProcess(row: ProcessRow) {
  const columns = jsonGuardado(row.columns);
  return {
    id: row.code, name: row.name, summary: row.summary || "",
    columns, rows: jsonGuardado(row.rows),
    notes: row.notes || "", criticals: row.criticals || "", nextSteps: row.next_steps || "", attachments: jsonGuardado(row.data),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

// Mesma regra dos outros espaços: o detalhe salva um pedaço de cada vez, então
// o que não vem no pedido continua como está gravado. Sem isso, mexer só nas
// Observações apagaria a tabela inteira.
function processFields(input: Record<string, unknown>, guardado?: ProcessRow) {
  const veio = (chave: string) => Object.prototype.hasOwnProperty.call(input, chave);
  const name = veio("name") ? String(input.name || "").trim() : String(guardado ? guardado.name : "");
  if (!name) throw new ApiError("Informe o nome do processo.", 400);

  // As linhas dependem das colunas para saber o tipo de cada célula: quando só
  // um dos dois vem no pedido, o outro é lido de volta do que está gravado.
  const columns = veio("columns") ? colunasDoProcesso(input.columns) : (colunasDoProcesso(jsonGuardado(guardado ? guardado.columns : "[]")));
  const rows = veio("rows") ? linhasDoProcesso(input.rows, columns) : linhasDoProcesso(jsonGuardado(guardado ? guardado.rows : "[]"), columns);
  const colunasEmTexto = JSON.stringify(columns), linhasEmTexto = JSON.stringify(rows);
  if (colunasEmTexto.length + linhasEmTexto.length > TETO_TABELA)
    throw new ApiError("A tabela deste processo ficou grande demais para ser salva. Divida em mais de um processo ou apague linhas que não são mais usadas.", 400);

  return {
    name: name.slice(0, 300),
    summary: veio("summary") ? String(input.summary || "").trim().slice(0, 4000) : String(guardado ? guardado.summary : ""),
    columns: colunasEmTexto,
    rows: linhasEmTexto,
    notes: veio("notes") ? String(input.notes || "").trim().slice(0, 20000) : String(guardado ? guardado.notes : ""),
    criticals: veio("criticals") ? String(input.criticals || "").trim().slice(0, 20000) : String(guardado ? guardado.criticals : ""),
    nextSteps: veio("nextSteps") ? String(input.nextSteps || "").trim().slice(0, 20000) : String(guardado ? guardado.next_steps : ""),
  };
}

/* ---------- Demanda crítica: espelho entre chamados e Criticidades ----------
   Um incidente ou requisição marcado como demanda crítica ganha um assunto
   correspondente no espaço de Criticidades, e os dois ficam ligados: tema,
   descrição, solicitante, data e responsáveis andam juntos nas duas telas.
   Status, prioridade, ações e pontos críticos ficam livres em cada espaço —
   os dois quadros têm vocabulários de status diferentes, e o plano de ação da
   criticidade não tem correspondente no chamado. */
const marcadoComoCritico = (valor: unknown) => valor === true || valor === 1 || valor === "1" || valor === "true" || valor === "Sim" || valor === "sim";

/* ---------- Status entre os dois espaços ----------
   Os quadros têm vocabulários diferentes: o do chamado detalha a esteira de
   desenvolvimento (Backlog, Em teste QA, Aguardando publicação…), o da
   criticidade tem só em aberto, concluído e cancelado. Fechar de um lado fecha
   do outro. Reabrir a criticidade só reabre o chamado quando ele também estava
   fechado: se o chamado estiver no meio da esteira, o status dele é mais
   específico e jogá-lo para o começo apagaria informação. */
const FECHAMENTOS = new Set(["concluido", "cancelado"]);
const semAcentoQuadro = (texto: string) => String(texto || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const estaFechado = (status: string) => FECHAMENTOS.has(semAcentoQuadro(status));

async function rotulosDoQuadro(env: Env, board: string) {
  const linhas = await env.DB.prepare("SELECT label FROM board_statuses WHERE board = ? ORDER BY position").bind(board).all<{ label: string }>();
  return (linhas.results || []).map((linha: { label: string }) => linha.label);
}

// Chamado -> criticidade: fechou, fecha igual; qualquer passo da esteira vira
// o primeiro status em aberto do quadro de criticidades.
async function statusCriticoPara(env: Env, statusChamado: string) {
  const lista = await rotulosDoQuadro(env, "critical");
  if (estaFechado(statusChamado)) {
    const igual = lista.find((rotulo: string) => semAcentoQuadro(rotulo) === semAcentoQuadro(statusChamado));
    if (igual) return igual;
  }
  return lista.find((rotulo: string) => !estaFechado(rotulo)) || lista[0] || "";
}

// Criticidade -> chamado: fechou, fecha igual. Voltou a ficar em aberto, só
// reabre o chamado que estava fechado.
async function statusChamadoPara(env: Env, board: string, statusCritico: string, statusAtual: string) {
  const lista = await rotulosDoQuadro(env, board);
  if (estaFechado(statusCritico)) {
    const igual = lista.find((rotulo: string) => semAcentoQuadro(rotulo) === semAcentoQuadro(statusCritico));
    return igual || statusAtual;
  }
  if (!estaFechado(statusAtual)) return statusAtual;
  return lista.find((rotulo: string) => !estaFechado(rotulo)) || statusAtual;
}

const diaDeHoje = () => new Date().toISOString().slice(0, 10);

async function statusInicialCritico(env: Env) {
  const linha = await env.DB.prepare("SELECT label FROM board_statuses WHERE board = 'critical' ORDER BY position LIMIT 1").first<{ label: string }>();
  return linha?.label || "Há pendências";
}

type CamposChamado = ReturnType<typeof ticketFields>;

async function criarEspelhoCritico(env: Env, ator: Identity, ticketId: string, board: string, fields: CamposChamado) {
  const topicId = id(); const criado = now();
  await env.DB.prepare("INSERT INTO critical_topics (id, code, subject, description, triggered_at, requester, owner, areas, priority, status, observations, critical_points, data, origin_ticket_id, origin_kind, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(topicId, `CRI-${topicId.slice(0, 8).toUpperCase()}`, fields.theme, fields.description, fields.occurredAt, fields.requester, fields.owner, "", "Média", await statusInicialCritico(env), "", "", JSON.stringify({ areas: [], owners: fields.owners }), ticketId, board, criado, criado, ator.userId, ator.userId).run();
  await env.DB.prepare("UPDATE service_tickets SET critical_id = ? WHERE id = ?").bind(topicId, ticketId).run();
  return topicId;
}

// As áreas impactadas só existem do lado da criticidade: preservá-las é o
// motivo de ler o data antes de regravar.
async function sincronizarEspelhoCritico(env: Env, ator: Identity, criticalId: string, fields: CamposChamado) {
  const atual = await env.DB.prepare("SELECT data FROM critical_topics WHERE id = ?").bind(criticalId).first<{ data: string }>();
  if (!atual) return;
  let extra: Record<string, any> = {};
  try { extra = JSON.parse(atual.data || "{}"); } catch { /* data remains recoverable */ }
  await ajustarPrazoEvidencia(env, "critical", criticalId, await statusCriticoPara(env, fields.status));
  await env.DB.prepare("UPDATE critical_topics SET subject = ?, description = ?, triggered_at = COALESCE(?, triggered_at), requester = COALESCE(?, requester), owner = ?, status = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ?")
    .bind(fields.theme, fields.description, fields.occurredAt, fields.requester || null, fields.owner, await statusCriticoPara(env, fields.status), JSON.stringify({ ...extra, owners: fields.owners }), now(), ator.userId, criticalId).run();
}

// Desmarcar a demanda desfaz o vínculo. O assunto só é apagado quando nada foi
// acrescentado a ele em Criticidades; havendo ação ou anotação, ele continua de
// pé como criticidade independente — perder esse trabalho seria pior do que
// deixar um registro a mais na tela.
async function soltarEspelhoCritico(env: Env, criticalId: string) {
  const topico = await env.DB.prepare("SELECT id, observations, critical_points, (SELECT COUNT(*) FROM critical_actions a WHERE a.topic_id = critical_topics.id) AS acoes FROM critical_topics WHERE id = ?").bind(criticalId).first<{ id: string; observations: string; critical_points: string; acoes: number }>();
  if (!topico) return "ausente";
  const temTrabalho = Number(topico.acoes || 0) > 0 || String(topico.observations || "").trim() !== "" || String(topico.critical_points || "").trim() !== "";
  if (temTrabalho) {
    await env.DB.prepare("UPDATE critical_topics SET origin_ticket_id = NULL, origin_kind = '' WHERE id = ?").bind(criticalId).run();
    return "mantido";
  }
  await env.DB.prepare("DELETE FROM critical_topics WHERE id = ?").bind(criticalId).run();
  return "apagado";
}

function criticalFields(input: Record<string, unknown>, validos: Set<string>) {
  const subject = String(input.subject || "").trim();
  if (!subject) throw new ApiError("Informe o assunto.", 400);
  const status = String(input.status || "Há pendências");
  if (!validos.has(status)) throw new ApiError("Status do assunto inválido.", 400);
  const priority = String(input.priority || "Média");
  if (!criticalPriorities.has(priority)) throw new ApiError("Prioridade inválida.", 400);
  const areas = Array.isArray(input.areas) ? input.areas.map(String).map(value => value.trim()).filter(Boolean) : String(input.areas || "").split(",").map(value => value.trim()).filter(Boolean);
  const owners = Array.isArray(input.owners) ? input.owners.map(String).map(value => value.trim()).filter(Boolean) : String(input.owners || "").split(",").map(value => value.trim()).filter(Boolean);
  return {
    subject, status, priority, owners,
    description: String(input.description || "").trim(),
    triggeredAt: onlyDate(input.triggeredAt),
    requester: String(input.requester || "").trim(),
    owner: owners.join(", "),
    areas: areas.join(", "),
    observations: String(input.observations || "").trim(),
    criticalPoints: String(input.criticalPoints || "").trim(),
    data: JSON.stringify({ areas, owners }),
  };
}

function actionFields(input: Record<string, unknown>) {
  const title = String(input.title || "").trim();
  if (!title) throw new ApiError("Informe o título da ação.", 400);
  const status = String(input.status || "Pendente");
  if (!actionStatuses.has(status)) throw new ApiError("Status da ação inválido.", 400);
  const priority = String(input.priority || "").trim();
  if (priority && !criticalPriorities.has(priority)) throw new ApiError("Prioridade inválida.", 400);
  const owners = Array.isArray(input.owners) ? input.owners.map(String).map(value => value.trim()).filter(Boolean) : [];
  return { title, status, priority, owner: owners.join(", "), startDate: onlyDate(input.startDate), dueDate: onlyDate(input.dueDate), data: JSON.stringify({ owners }) };
}

// O formulário envia o código visível do projeto (PRJ-…); a coluna guarda o id interno.
async function resolveProjectId(env: Env, value: string | null) {
  if (!value) return null;
  const row = await env.DB.prepare("SELECT id FROM project_records WHERE code = ? OR id = ?").bind(value, value).first<{ id: string }>();
  if (!row) throw new ApiError("Projeto associado não encontrado.", 400);
  return row.id;
}

// Normaliza a entrada do formulário de tarefa para as colunas da tabela.
// Salvamento parcial: trocar o status pelo detalhe, arrastar no kanban ou mexer
// só na prioridade manda uma parte dos campos. O que não vem no pedido fica como
// está gravado — antes, o que faltasse era apagado do registro sem aviso.
function teamTaskFields(input: Record<string, unknown>, validos: Set<string>, guardado?: TeamTaskRow) {
  const veio = (chave: string) => Object.prototype.hasOwnProperty.call(input, chave);
  const texto = (chave: string, atual: string) => (veio(chave) ? String(input[chave] || "").trim() : atual);
  const title = texto("title", String(guardado ? guardado.title : ""));
  if (!title) throw new ApiError("Informe o título da tarefa.", 400);
  const status = veio("status") ? String(input.status || "Backlog de Ideação") : String(guardado ? guardado.status : "Backlog de Ideação");
  if (!validos.has(status)) throw new ApiError("Status da tarefa inválido.", 400);
  const priority = texto("priority", String(guardado ? guardado.priority : ""));
  if (priority && !teamTaskPriorities.has(priority)) throw new ApiError("Prioridade inválida.", 400);
  const donosGuardados = guardado && guardado.owner ? guardado.owner.split(",").map(parte => parte.trim()).filter(Boolean) : [];
  const owners = veio("owners")
    ? (Array.isArray(input.owners) ? input.owners.map(String).map(value => value.trim()).filter(Boolean) : [])
    : donosGuardados;
  const date = (value: unknown) => { const text = String(value || "").trim(); return text ? text.slice(0, 10) : null; };
  const dia = (chave: string, atual: string | null) => (veio(chave) ? date(input[chave]) : atual);
  const jornada = veio("journeyId") ? (String(input.journeyId || "").trim() || null) : (guardado ? guardado.journey_id || null : null);
  return {
    title, status, priority,
    // Jornada e marco vêm juntos: sem jornada, o marco não faz sentido.
    journeyId: jornada,
    journeyMilestone: jornada ? (veio("journeyMilestone") ? (String(input.journeyMilestone || "").trim() || null) : (guardado ? guardado.journey_milestone || null : null)) : null,
    description: texto("description", String(guardado ? guardado.description : "")),
    owner: owners.join(", "),
    projectId: veio("projectId") ? (String(input.projectId || "").trim() || null) : (guardado ? guardado.project_id || null : null),
    milestoneId: veio("milestoneId") ? (String(input.milestoneId || "").trim() || null) : (guardado ? guardado.milestone_id || null : null),
    plannedStart: dia("plannedStart", guardado ? guardado.planned_start : null), actualStart: dia("actualStart", guardado ? guardado.actual_start : null),
    plannedEnd: dia("plannedEnd", guardado ? guardado.planned_end : null), actualEnd: dia("actualEnd", guardado ? guardado.actual_end : null),
    deliveries: texto("deliveries", String(guardado ? guardado.deliveries : "")),
    observations: texto("observations", String(guardado ? guardado.observations : "")),
    risks: texto("risks", String(guardado ? guardado.risks : "")),
    blockers: texto("blockers", String(guardado ? guardado.blockers : "")),
    data: JSON.stringify({ owners }),
  };
}

async function api(request: Request, env: Env, url: URL) {
  try {
    if (url.pathname === "/api/me") {
      const state = await accessStatus(env, await identity(request, env));
      // A tela precisa saber se ja ha foto para decidir entre a imagem e as iniciais.
      const fotoPropria = state.record ? await env.DB.prepare("SELECT 1 AS tem FROM user_photos WHERE user_id = ?").bind(state.record.id).first<{ tem: number }>() : null;
      const pending = state.admin ? await env.DB.prepare("SELECT id, display_name, email, requested_at FROM portal_users WHERE status = 'PENDING' ORDER BY requested_at ASC").all<{ id: string; display_name: string; email: string; requested_at: number }>() : { results: [] };
      return json({ authenticated: true, ssoEnabled: true, status: state.record?.status || "NONE", admin: state.admin, owner: state.owner, user: { id: state.record?.id || "", name: state.record?.display_name || state.actor.name, email: state.actor.email, role: state.record ? publicRole(state.record.role) : "Consultor", roleKey: state.record?.role || "USER", processos: state.analista ? state.processos : "ALL", hasPhoto: Boolean(fotoPropria) }, pending: pending.results.map(item => ({ id: item.id, name: item.display_name, email: item.email, requestedAt: item.requested_at })), signOutUrl: env.ACCESS_TEAM_DOMAIN ? `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/logout` : null });
    }
    if (url.pathname === "/api/access/session" && request.method === "POST") {
      sameOrigin(request);
      const state = await accessStatus(env, await identity(request, env));
      const outcome = state.record?.status === "APPROVED" ? "SUCCESS" : state.record?.status === "DISABLED" ? "DISABLED" : state.record?.status === "DENIED" ? "DENIED" : "PENDING";
      const recent = await env.DB.prepare("SELECT occurred_at FROM access_events WHERE platform_user_id = ? ORDER BY occurred_at DESC LIMIT 1").bind(state.actor.userId).first<{ occurred_at: number }>();
      if (!recent || now() - recent.occurred_at > 60_000) await env.DB.prepare("INSERT INTO access_events (id, platform_user_id, email, display_name, outcome, occurred_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id(), state.actor.userId, state.actor.email, state.actor.name, outcome, now()).run();
      return json({ ok: true });
    }
    if (url.pathname === "/api/access/request" && request.method === "POST") {
      sameOrigin(request);
      const actor = await identity(request, env); const state = await accessStatus(env, actor);
      if (!state.record) {
        // O Cloudflare Access só informa o e-mail, então o nome vem do próprio
        // solicitante. Sem nome válido, cai no e-mail como antes.
        const input = await request.json().catch(() => ({})) as { name?: unknown };
        const informed = String(input.name ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
        const displayName = informed.length >= 2 ? informed : actor.name;
        const userId = id();
        await env.DB.prepare("INSERT INTO portal_users (id, platform_user_id, email, display_name, status, role, requested_at) VALUES (?, ?, ?, ?, 'PENDING', 'USER', ?)").bind(userId, actor.userId, actor.email, displayName, now()).run();
        await audit(env, actor.userId, "ACCESS_REQUESTED", userId);
        await activity(env, actor, "ACCESS_REQUEST", `${displayName} solicitou acesso à plataforma.`, "admin/pending");
        return json({ message: "Solicitação enviada para aprovação." }, 202);
      }
      return json({ message: state.record.status === "APPROVED" ? "Seu acesso já está aprovado." : "Sua solicitação já está em análise." });
    }
    const review = url.pathname.match(/^\/api\/admin\/access\/([^/]+)$/);
    if (review && request.method === "PATCH") {
      sameOrigin(request);
      // Quem entra na plataforma é decisão do Proprietário. Administrador
      // gerencia o que já está dentro, mas não abre a porta.
      const state = await approved(env, request); if (!state.owner) throw new ApiError("Somente o perfil Proprietário pode aprovar ou negar acessos.", 403);
      const body = await request.json() as { action?: "APPROVED" | "DENIED" };
      if (body.action !== "APPROVED" && body.action !== "DENIED") throw new ApiError("Ação inválida.", 400);
      const target = await env.DB.prepare("SELECT id, display_name, email FROM portal_users WHERE id = ? AND status = 'PENDING'").bind(decodeURIComponent(review[1])).first<{ id: string; display_name: string; email: string }>();
      if (!target) throw new ApiError("Solicitação pendente não encontrada.", 404);
      await env.DB.prepare("UPDATE portal_users SET status = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?").bind(body.action, now(), state.actor.userId, target.id).run();
      await audit(env, state.actor.userId, body.action === "APPROVED" ? "ACCESS_APPROVED" : "ACCESS_DENIED", target.id);
      await activity(env, state.actor, "ACCESS_REVIEW", `${state.actor.name} ${body.action === "APPROVED" ? "aprovou" : "negou"} o acesso de ${target.display_name}.`, "admin/users");
      return json({ ok: true });
    }
    if (url.pathname === "/auth/logout" && request.method === "POST") return json({ ok: true });

    const state = await approved(env, request);

    /* ---------- Tranca do Analista de Processos ----------
       Este perfil existe para ver processos, e mais nada. Proteger rota por
       rota daria na primeira rota nova esquecida, então a regra é ao
       contrário: só passa o que está nesta lista curta; todo o resto é
       negado, inclusive o que for criado depois. */
    if (state.analista) {
      const liberadas = [
        /^\/api\/me$/,
        /^\/api\/portal\/status$/,
        /^\/api\/access\/session$/,
        /^\/api\/processes$/,
        /^\/api\/processes\/[^/]+(\/detail)?$/,
        /^\/api\/users\/active$/,
        /^\/api\/users\/[^/]+\/photo$/,
      ];
      const podeEsteCaminho = liberadas.some(regra => regra.test(url.pathname));
      // Só leitura: criar, alterar e apagar continuam com quem administra.
      const soLeitura = request.method === "GET" || url.pathname === "/api/access/session";
      if (!podeEsteCaminho || !soLeitura) throw new ApiError("Seu acesso é apenas ao espaço de Processos.", 403);
    }

    if (url.pathname === "/api/portal/status") {
      const latest = await env.DB.prepare("SELECT created_at FROM activity_log ORDER BY created_at DESC LIMIT 1").first<{ created_at: number }>();
      return json({ updatedAt: latest?.created_at || now() });
    }
    if (url.pathname === "/api/projects" && request.method === "GET") {
      // As quatro consultas da listagem são independentes: vão juntas, em
      // paralelo (em fila, cada uma somava a viagem até o banco nos EUA).
      const todayIso = new Date().toISOString().slice(0, 10);
      const horizonIso = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      // "Atrasada" segue o mesmo critério do slide: término vencido OU início
      // previsto já passado sem que a atividade tenha começado.
      const overdueTest = "((COALESCE(planned_end, due_date) IS NOT NULL AND COALESCE(planned_end, due_date) < ?) OR (actual_start IS NULL AND planned_start IS NOT NULL AND planned_start < ?))";
      const [rows, jornadaRows, somaJornada, deadlines] = await Promise.all([
        env.DB.prepare("SELECT id, code, name, area, status, type, lecom, owner, description, data, attachments, kind, journey_id, created_at, updated_at FROM project_records WHERE kind <> 'journey' ORDER BY created_at DESC").all<ProjectRow>(),
        // Jornadas vêm na mesma resposta: a tela mostra as duas seções juntas.
        env.DB.prepare("SELECT id, code, name, area, status, type, lecom, owner, description, data, attachments, kind, journey_id, created_at, updated_at FROM project_records WHERE kind = 'journey' ORDER BY name").all<ProjectRow>(),
        // Quantos LECOMs cada jornada reúne, e em que status estão.
        env.DB.prepare("SELECT journey_id, status, COUNT(*) AS total FROM project_records WHERE journey_id IS NOT NULL AND kind <> 'journey' GROUP BY journey_id, status").all<{ journey_id: string; status: string; total: number }>(),
        // Contagem de atividades vencidas e a vencer, agregada em uma consulta só —
        // a listagem não carrega tarefas, e buscar projeto a projeto seria inviável.
        env.DB.prepare(`SELECT project_id, SUM(CASE WHEN ${overdueTest} THEN 1 ELSE 0 END) AS overdue, SUM(CASE WHEN NOT ${overdueTest} AND COALESCE(planned_end, due_date) >= ? AND COALESCE(planned_end, due_date) <= ? THEN 1 ELSE 0 END) AS soon FROM project_tasks WHERE status <> 'Concluído' GROUP BY project_id`).bind(todayIso, todayIso, todayIso, todayIso, todayIso, horizonIso).all<{ project_id: string; overdue: number; soon: number }>(),
      ]);
      const porJornada = new Map(jornadaRows.results.map(linha => [linha.id, { id: linha.code, name: linha.name }]));
      const resumoJornada = new Map<string, { total: number; byStatus: Record<string, number> }>();
      for (const linha of somaJornada.results) {
        const atual = resumoJornada.get(linha.journey_id) || { total: 0, byStatus: {} as Record<string, number> };
        atual.total += Number(linha.total); atual.byStatus[linha.status] = Number(linha.total);
        resumoJornada.set(linha.journey_id, atual);
      }
      const byProject = new Map(deadlines.results.map(row => [row.project_id, row]));
      const items = rows.results.map(row => { const alert = byProject.get(row.id); const vinculo = row.journey_id ? porJornada.get(row.journey_id) || null : null; return { ...mapProject(row), journey: vinculo, journeyId: vinculo ? vinculo.id : null, alerts: { overdue: Number(alert?.overdue || 0), soon: Number(alert?.soon || 0) } }; });
      const journeys = jornadaRows.results.map(row => {
        const resumo = resumoJornada.get(row.id) || { total: 0, byStatus: {} as Record<string, number> };
        const alert = byProject.get(row.id);
        return { ...mapProject(row), projectCount: resumo.total, projectsByStatus: resumo.byStatus, alerts: { overdue: Number(alert?.overdue || 0), soon: Number(alert?.soon || 0) } };
      });
      return json({ items, journeys, meta: { total: items.length, source: "Portal de Projetos", syncedAt: new Date().toISOString() } });
    }
    if (url.pathname === "/api/projects" && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar projetos.", 403);
      const input = await request.json() as Record<string, unknown>;
      // Jornada e LECOM entram pelo mesmo endpoint, com regras diferentes.
      const ehJornada = input.kind === "journey";
      const name = String(input.name || "").trim(); const area = String(input.area || "").trim(); const objective = String(input.objective || "").trim();
      const type = ehJornada ? "Jornada" : (["Projeto", "Melhoria", "Entrega Operacional", "Transformação"].includes(String(input.type)) ? String(input.type) : "");
      const workflowStatus = String(input.workflowStatus || ""); const openedDate = String(input.openedDate || ""); const active = String(input.active || ""); const prioritized = String(input.prioritized || "");
      // Data de abertura passou a ser opcional: nem todo projeto herdado tem essa data.
      if (ehJornada) { /* Jornada não exige mais nenhum campo preenchido no cadastro. */ }
      else if (!name || !objective || !type || !workflowStatus || !active || !prioritized) throw new ApiError("Preencha os campos obrigatórios do cadastro.", 400);
      const dashboardStatus = ehJornada ? (statusLabels.has(String(input.status || "")) ? String(input.status) : "Pendente") : statusDoQuadro(workflowStatus);
      if (!dashboardStatus) throw new ApiError("Status informado não é válido.", 400);
      await conferirLecomUnico(env, String(input.lecom || "").trim() || null);
      const projectId = id(); const code = `PRJ-${projectId.slice(0, 8).toUpperCase()}`;
      // A data de criação do card é sempre o instante do cadastro. Não vem do
      // formulário: quando vinha, era confundida com a data de abertura do
      // LECOM e o card novo nascia no fim da lista.
      const created = now();
      // Jornada é um registro de projeto marcado — assim herda marcos,
      // atividades, anexos e status report sem nada duplicado.
      const kind = input.kind === "journey" ? "journey" : "project";
      const journeyId = kind === "journey" ? null : await resolverJornada(env, input.journeyId);
      const sac = String(input.hasImpact) === "Sim" && String(input.impactType || "").split(",").map(tipo => tipo.trim()).includes("SAC/NIP") ? "Sim" : "Não";
      const termoProjetoNovo = termoDeAceiteDe(input, { possui: "", link: "", justificativa: "" });
      if (!ehJornada && dashboardStatus === "Concluídos") exigirTermoDeAceite("o projeto", termoProjetoNovo);
      const data = { ...input, hasAcceptance: termoProjetoNovo.possui, acceptanceLink: termoProjetoNovo.link, acceptanceWaiver: termoProjetoNovo.justificativa, workflowStatus, objective, deliveries: Array.isArray(input.deliveries) ? input.deliveries : [], dates: { opened: openedDate, conclusion: input.conclusionDate || null }, details: { justification: input.justification || "", defense: input.defense || "", systems: input.systems || "", hasImpact: input.hasImpact || "Não", impactType: input.impactType || "", impactDescription: input.impactDescription || "", requester: input.requester || "", vicePresident: input.vicePresident || "", directorate: input.directorate || "", grouping: input.grouping || "", leader: input.leader || "", prioritizationYear: input.prioritizationYear || "", quarters: input.quarters || [], transferred: input.transferred || "Não", originArea: input.originArea || "", destinationArea: input.destinationArea || "" }, theme: input.grouping || "Não informado", sac, squad: input.squad || "Não informado", reporter: input.requester || state.actor.name, progress: 0 };
      await env.DB.prepare("INSERT INTO project_records (id, code, name, area, status, type, lecom, owner, description, data, kind, journey_id, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(projectId, code, name, area, dashboardStatus, type, String(input.lecom || "").trim() || null, String(input.owner || state.actor.name), objective, JSON.stringify(data), kind, journeyId, created, now(), state.actor.userId, state.actor.userId).run();
      if (kind === "journey") await sincronizarLecoms(env, projectId, input.lecoms);
      await activity(env, state.actor, "PROJECT_CREATED", `${state.actor.name} criou ${kind === "journey" ? "a jornada" : "o projeto"} ${name}.`, `projects/${code}`);
      const jornadasAjustadas = await reconciliarJornadas(env, state.actor);
      return json({ jornadasAjustadas,  id: projectId, key: code, code }, 201);
    }
    const customOptionsField = url.pathname.match(/^\/api\/options\/(squad|area)$/);
    if (customOptionsField && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT value FROM custom_options WHERE field = ? ORDER BY created_at").bind(customOptionsField[1]).all<{ value: string }>();
      return json({ items: rows.results.map(row => row.value) });
    }
    if (customOptionsField && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar novas opções.", 403);
      const input = await request.json() as { value?: string };
      const value = String(input.value || "").trim();
      if (!value) throw new ApiError("Informe um valor para a nova opção.", 400);
      await env.DB.prepare("INSERT OR IGNORE INTO custom_options (id, field, value, created_at, created_by) VALUES (?, ?, ?, ?, ?)").bind(id(), customOptionsField[1], value, now(), state.actor.userId).run();
      const rows = await env.DB.prepare("SELECT value FROM custom_options WHERE field = ? ORDER BY created_at").bind(customOptionsField[1]).all<{ value: string }>();
      return json({ items: rows.results.map(row => row.value) }, 201);
    }
    const projectStatus = url.pathname.match(/^\/api\/projects\/([^/]+)\/status$/);
    if (projectStatus && request.method === "PATCH") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar projetos.", 403);
      const input = await request.json() as { status?: string; hasAcceptance?: unknown; acceptanceLink?: unknown; acceptanceWaiver?: unknown }; const targetStatus = input.status;
      if (!targetStatus || !statusLabels.has(targetStatus)) throw new ApiError("Status de destino inválido.", 400);
      const code = decodeURIComponent(projectStatus[1]); const project = await env.DB.prepare("SELECT id, name, status, kind, data FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string; status: string; kind: string; data: string }>();
      if (!project) throw new ApiError("Projeto não encontrado.", 404);
      // Concluir por aqui vale a mesma regra do formulário. A jornada fica de
      // fora: ela é um agrupador, não uma demanda que se encerra com termo.
      let dadosProjeto: Record<string, any> = {};
      try { dadosProjeto = JSON.parse(project.data || "{}"); } catch { /* registro legado recuperável */ }
      let termoProjeto: TermoDeAceite | null = null;
      if (targetStatus === "Concluídos" && project.kind !== "journey") {
        termoProjeto = termoDeAceiteDe(input as Record<string, unknown>, { possui: dadosProjeto.hasAcceptance || "", link: dadosProjeto.acceptanceLink || "", justificativa: dadosProjeto.acceptanceWaiver || "" });
        exigirTermoDeAceite("o projeto", termoProjeto);
      }
      if (project.status !== targetStatus) {
        // O status do workflow (o do cadastro) acompanha a troca feita pelo card.
        // Sem isso, o "Ver detalhes" abria com o status antigo e, ao salvar,
        // devolvia o projeto para ele. Se o workflow gravado já leva ao mesmo
        // status (ex.: "Aprovado" → Pendente), ele fica como está.
        const WORKFLOW_DO_QUADRO: Record<string, string> = { "Backlog de Ideação": "Backlog de Ideação", "Pendente": "Pendente", "Em Especificação": "Especificação Técnica", "Em Desenvolvimento": "Em Desenvolvimento", "Em teste QA": "Em teste QA", "Em piloto": "Em piloto", "Em operação assistida": "Em operação assistida", "Em Stand by": "Em Stand by", "Em Retomada": "Em Retomada", "Concluídos": "Concluído", "Cancelados": "Cancelado" };
        const novoWorkflow = project.kind !== "journey" && statusDoQuadro(dadosProjeto.workflowStatus) !== targetStatus ? WORKFLOW_DO_QUADRO[targetStatus] : undefined;
        if (termoProjeto || novoWorkflow) {
          const comTermo = { ...dadosProjeto, ...(termoProjeto ? { hasAcceptance: termoProjeto.possui, acceptanceLink: termoProjeto.link, acceptanceWaiver: termoProjeto.justificativa } : {}), ...(novoWorkflow ? { workflowStatus: novoWorkflow } : {}) };
          await env.DB.prepare("UPDATE project_records SET data = ? WHERE code = ?").bind(JSON.stringify(comTermo), code).run();
        }
        await env.DB.prepare("UPDATE project_records SET status = ?, updated_at = ?, updated_by = ? WHERE code = ?").bind(targetStatus, now(), state.actor.userId, code).run();
        await ajustarPrazoEvidencia(env, "projects", project.id, targetStatus);
        await activity(env, state.actor, "PROJECT_STATUS", `${state.actor.name} moveu ${project.name} de ${project.status} para ${targetStatus}.`, `projects/${code}`);
      }
      const jornadasAjustadas = await reconciliarJornadas(env, state.actor);
      return json({ key: code, status: jornadasAjustadas.find(jornada => jornada.code === code)?.novo || targetStatus, jornadasAjustadas });
    }
    const projectDetail = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectDetail && request.method === "GET") {
      const code = decodeURIComponent(projectDetail[1]);
      const project = await env.DB.prepare("SELECT id, code, name, area, status, type, lecom, owner, description, data, attachments, kind, journey_id, created_at, updated_at FROM project_records WHERE code = ?").bind(code).first<ProjectRow>();
      if (!project) throw new ApiError("Projeto não encontrado.", 404);
      // Tudo o que depende só do projeto vai junto, em paralelo: o banco fica
      // longe (EUA) e cada consulta em fila somava ~130 ms à abertura da tela.
      const [milestones, tasks, report, linked, jornadaDoProjeto, autoresProjeto] = await Promise.all([
      env.DB.prepare("SELECT id, name, position, status FROM project_milestones WHERE project_id = ? ORDER BY position").bind(project.id).all<{ id: string; name: string; position: number; status: string }>(),
      env.DB.prepare("SELECT id, milestone_id, title, owner, planned_start, actual_start, planned_end, actual_end, due_date, priority, blockers, status, position, depends_on FROM project_tasks WHERE project_id = ? ORDER BY position").bind(project.id).all<{ id: string; milestone_id: string | null; title: string; owner: string | null; planned_start: string | null; actual_start: string | null; planned_end: string | null; actual_end: string | null; due_date: string | null; priority: string | null; blockers: string | null; status: string; position: number }>(),
      env.DB.prepare("SELECT execution_plan, risks, next_activities, observations, updated_at FROM project_status_reports WHERE project_id = ?").bind(project.id).first<{ execution_plan: string; risks: string; next_activities: string; observations: string; updated_at: number }>(),
      // Tarefas da equipe vinculadas a este projeto aparecem dentro do marco escolhido.
      env.DB.prepare("SELECT id, code, title, owner, status, priority, blockers, project_position, milestone_id, planned_start, actual_start, planned_end, actual_end FROM team_tasks WHERE project_id = ? AND milestone_id IS NOT NULL ORDER BY project_position").bind(project.id).all<{ id: string; code: string; title: string; owner: string; status: string; milestone_id: string; planned_start: string | null; actual_start: string | null; planned_end: string | null; actual_end: string | null }>(),
      // Do outro lado: um LECOM sabe a que jornada pertence.
      project.journey_id
        ? env.DB.prepare("SELECT code, name FROM project_records WHERE id = ?").bind(project.journey_id).first<{ code: string; name: string }>()
        : Promise.resolve(null),
      autoresPorId(env),
      ]);
      let form: Record<string, unknown> = {}; try { form = JSON.parse(project.data || "{}"); } catch { /* recoverable legacy record */ }
      // Jornada: o compilado das atividades de todos os LECOMs ligados a ela.
      // Cada linha carrega de qual LECOM veio, que é o pedido central da tela.
      let journey: unknown = undefined;
      if (project.kind === "journey") {
        const [lecoms, daJornada] = await Promise.all([
          env.DB.prepare("SELECT id, code, name, status, type, lecom, owner, data FROM project_records WHERE journey_id = ? ORDER BY name").bind(project.id).all<any>(),
          // Tarefas da equipe ligadas direto a jornada entram no mesmo compilado,
          // no marco escolhido no cadastro delas.
          env.DB.prepare("SELECT id, code, title, owner, status, priority, blockers, journey_milestone, planned_start, planned_end, actual_start, actual_end FROM team_tasks WHERE journey_id = ?").bind(project.id).all<any>(),
        ]);
        const ids = lecoms.results.map(linha => linha.id);
        const marcadores = ids.map(() => "?").join(",");
        const atividades = ids.length
          ? await env.DB.prepare(`SELECT t.project_id, t.id, t.title, t.owner, t.status, t.priority, t.planned_start, t.planned_end, t.actual_start, t.actual_end, t.due_date, t.blockers, m.name AS milestone_name, m.position AS milestone_position FROM project_tasks t LEFT JOIN project_milestones m ON m.id = t.milestone_id WHERE t.project_id IN (${marcadores}) ORDER BY m.position, t.position`).bind(...ids).all<any>()
          : { results: [] as any[] };
        const porLecom = new Map(lecoms.results.map(linha => [linha.id, { id: linha.code, name: linha.name, lecom: linha.lecom || "" }]));
        journey = {
          projects: lecoms.results.map(linha => {
            let extra: Record<string, any> = {}; try { extra = JSON.parse(linha.data || "{}"); } catch { /* legado */ }
            return { id: linha.code, name: linha.name, status: linha.status, type: linha.type, lecom: linha.lecom || extra.lecom || "", owner: linha.owner || "" };
          }),
          tasks: [...(daJornada.results || []).map((linha: any) => ({
            ...linha,
            project: { id: linha.code, name: linha.title, lecom: "" },
            ehTarefaDaEquipe: true,
            milestone_name: linha.journey_milestone || "Sem marco",
          })), ...(atividades.results || []).map(linha => ({
            ...linha,
            stored_status: linha.status, status: statusDaAtividade(linha, hojeNoBrasil()),
            project: porLecom.get(linha.project_id) || null,
            milestone_name: linha.milestone_name || "Sem marco",
          }))],
        };
      }
      return json({ project: { ...mapProject(project), updatedByName: nomeDoAutor(autoresProjeto, project.updated_by), form, journeyId: jornadaDoProjeto ? jornadaDoProjeto.code : null, journey: jornadaDoProjeto ? { id: jornadaDoProjeto.code, name: jornadaDoProjeto.name } : null }, journey, milestones: milestones.results, tasks: tasks.results.map(linha => ({ ...linha, stored_status: linha.status, status: statusDaAtividade(linha, hojeNoBrasil()) })), teamTasks: linked.results, statusReport: report || { execution_plan: "", risks: "", next_activities: "", observations: "" }, canEdit: state.admin, canEditObservations: state.admin || state.record?.role === "CORPORATE" });
    }
    if (projectDetail && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar projetos.", 403);
      const code = decodeURIComponent(projectDetail[1]);
      const existing = await env.DB.prepare("SELECT id, data, owner, kind FROM project_records WHERE code = ?").bind(code).first<{ id: string; data: string; owner: string; kind: string }>();
      if (!existing) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as Record<string, unknown>;
      // Jornada e LECOM entram pelo mesmo endpoint, com regras diferentes.
      const ehJornada = existing.kind === "journey";
      const name = String(input.name || "").trim(); const area = String(input.area || "").trim(); const objective = String(input.objective || "").trim();
      const type = ehJornada ? "Jornada" : (["Projeto", "Melhoria", "Entrega Operacional", "Transformação"].includes(String(input.type)) ? String(input.type) : "");
      const workflowStatus = String(input.workflowStatus || ""); const openedDate = String(input.openedDate || ""); const active = String(input.active || ""); const prioritized = String(input.prioritized || "");
      // Data de abertura passou a ser opcional: nem todo projeto herdado tem essa data.
      if (ehJornada) { /* Jornada não exige mais nenhum campo preenchido no cadastro. */ }
      else if (!name || !objective || !type || !workflowStatus || !active || !prioritized) throw new ApiError("Preencha os campos obrigatórios do cadastro.", 400);
      const dashboardStatus = ehJornada ? (statusLabels.has(String(input.status || "")) ? String(input.status) : "Pendente") : statusDoQuadro(workflowStatus);
      if (!dashboardStatus) throw new ApiError("Status informado não é válido.", 400);
      await conferirLecomUnico(env, String(input.lecom || "").trim() || null, code);
      let previous: Record<string, any> = {}; try { previous = JSON.parse(existing.data || "{}"); } catch { /* registro legado recuperável */ }
      const updated = now();
      const hasImpactInput = input.hasImpact ?? previous.details?.hasImpact ?? "Não"; const impactTypeInput = input.impactType ?? previous.details?.impactType ?? "";
      const sac = String(hasImpactInput) === "Sim" && String(impactTypeInput || "").split(",").map(tipo => tipo.trim()).includes("SAC/NIP") ? "Sim" : "Não";
      // Mesma exigência do kanban: concluir precisa do termo ou da justificativa.
      const termoProjetoForm = termoDeAceiteDe(input, { possui: previous.hasAcceptance || "", link: previous.acceptanceLink || "", justificativa: previous.acceptanceWaiver || "" });
      if (!ehJornada && dashboardStatus === "Concluídos") exigirTermoDeAceite("o projeto", termoProjetoForm);
      const data = { ...previous, ...input, hasAcceptance: termoProjetoForm.possui, acceptanceLink: termoProjetoForm.link, acceptanceWaiver: termoProjetoForm.justificativa, workflowStatus, objective, deliveries: Array.isArray(input.deliveries) ? input.deliveries : (previous.deliveries || []), dates: { ...(previous.dates || {}), opened: openedDate, conclusion: input.conclusionDate || previous.dates?.conclusion || null }, details: { justification: input.justification ?? previous.details?.justification ?? "", defense: input.defense ?? previous.details?.defense ?? "", systems: input.systems ?? previous.details?.systems ?? "", hasImpact: hasImpactInput, impactType: impactTypeInput, impactDescription: input.impactDescription ?? previous.details?.impactDescription ?? "", requester: input.requester ?? previous.details?.requester ?? "", vicePresident: input.vicePresident ?? previous.details?.vicePresident ?? "", directorate: input.directorate ?? previous.details?.directorate ?? "", grouping: input.grouping ?? previous.details?.grouping ?? "", leader: input.leader ?? previous.details?.leader ?? "", prioritizationYear: input.prioritizationYear ?? previous.details?.prioritizationYear ?? "", quarters: input.quarters ?? previous.details?.quarters ?? [], transferred: input.transferred ?? previous.details?.transferred ?? "Não", originArea: input.originArea ?? previous.details?.originArea ?? "", destinationArea: input.destinationArea ?? previous.details?.destinationArea ?? "" }, theme: input.grouping || previous.theme || "Não informado", sac, squad: input.squad || previous.squad || "Não informado", reporter: input.requester || previous.reporter || state.actor.name, progress: previous.progress || 0 };
      const owner = String(input.owner || previous.owner || existing.owner);

      // Jornada não se vincula a outra jornada; LECOM pode trocar de jornada ou sair.
      const journeyId = existing.kind === "journey" ? null : await resolverJornada(env, input.journeyId, existing.id);
      await env.DB.prepare("UPDATE project_records SET journey_id = ?, updated_at = ? WHERE code = ?").bind(journeyId, updated, code).run();
      await env.DB.prepare("UPDATE project_records SET name = ?, area = ?, status = ?, type = ?, lecom = ?, owner = ?, description = ?, data = ?, updated_at = ?, updated_by = ? WHERE code = ?").bind(name, area, dashboardStatus, type, String(input.lecom || "").trim() || null, owner, objective, JSON.stringify(data), updated, state.actor.userId, code).run();
      await ajustarPrazoEvidencia(env, "projects", existing.id, dashboardStatus);
      if (ehJornada) await sincronizarLecoms(env, existing.id, input.lecoms);
      await activity(env, state.actor, "PROJECT_UPDATED", `${state.actor.name} atualizou o cadastro ${ehJornada ? "da jornada" : "do projeto"} ${name}.`, `projects/${code}`);
      const jornadasAjustadas = await reconciliarJornadas(env, state.actor);
      return json({ ok: true, code, jornadasAjustadas });
    }
    if (projectDetail && request.method === "DELETE") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem excluir projetos.", 403);
      const code = decodeURIComponent(projectDetail[1]); const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>();
      if (!project) throw new ApiError("Projeto não encontrado.", 404);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM project_status_reports WHERE project_id = ?").bind(project.id),
        env.DB.prepare("DELETE FROM project_tasks WHERE project_id = ?").bind(project.id),
        env.DB.prepare("UPDATE project_records SET journey_id = NULL WHERE journey_id = ?").bind(project.id),
        env.DB.prepare("DELETE FROM project_milestones WHERE project_id = ?").bind(project.id),
        env.DB.prepare("DELETE FROM card_evidences WHERE record_id = ?").bind(project.id),
        env.DB.prepare("DELETE FROM project_records WHERE id = ?").bind(project.id),
      ]);
      await activity(env, state.actor, "PROJECT_DELETED", `${state.actor.name} excluiu o projeto ${project.name}.`, "projects");
      return json({ ok: true });
    }
    const projectMilestones = url.pathname.match(/^\/api\/projects\/([^/]+)\/milestones$/);
    if (projectMilestones && request.method === "POST") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem criar marcos.", 403);
      const code = decodeURIComponent(projectMilestones[1]); const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as { names?: string[] }; const requested = (input.names || []).map(name => String(name).trim()).filter(Boolean).slice(0, 20); if (!requested.length) throw new ApiError("Selecione ao menos um marco.", 400);
      const current = await env.DB.prepare("SELECT name FROM project_milestones WHERE project_id = ?").bind(project.id).all<{ name: string }>();
      const normalizeMilestone = (name: string) => name.toLocaleLowerCase("pt-BR").replace(/[\s-]+/g, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/^producao$/, "emproducao");
      const existing = new Set(current.results.map(item => normalizeMilestone(item.name))); const names = requested.filter(name => { const key = normalizeMilestone(name); if (existing.has(key)) return false; existing.add(key); return true; });
      if (!names.length) return json({ ok: true, created: 0 });
      const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM project_milestones WHERE project_id = ?").bind(project.id).first<{ total: number }>();
      await env.DB.batch(names.map((name, index) => env.DB.prepare("INSERT INTO project_milestones (id, project_id, name, position, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Pendente', ?, ?)").bind(id(), project.id, name, Number(count?.total || 0) + index, now(), now())));
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "MILESTONE_CREATED", `${state.actor.name} criou marcos em ${project.name}.`, `projects/${code}`); return json({ ok: true }, 201);
    }
    // Precisa vir antes de milestoneUpdate: "/milestones/reorder" também casa com aquela rota.
    const milestoneReorder = url.pathname.match(/^\/api\/projects\/([^/]+)\/milestones\/reorder$/);
    if (milestoneReorder && request.method === "PUT") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem reordenar marcos.", 403);
      const code = decodeURIComponent(milestoneReorder[1]);
      const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as { order?: unknown };
      const order = Array.isArray(input.order) ? input.order.map(String) : [];
      if (!order.length) throw new ApiError("Informe a nova ordem dos marcos.", 400);
      const rows = await env.DB.prepare("SELECT id FROM project_milestones WHERE project_id = ? ORDER BY position").bind(project.id).all<{ id: string }>();
      const existentes: string[] = (rows.results || []).map((row: { id: string }) => row.id);
      if (order.some(marcoId => !existentes.includes(marcoId))) throw new ApiError("Marco fora deste projeto.", 400);
      // Algum marco que não veio na lista vai para o fim, na ordem de antes.
      const completa = [...order, ...existentes.filter(marcoId => !order.includes(marcoId))];
      const stamp = now();
      await env.DB.batch(completa.map((marcoId, index) => env.DB.prepare("UPDATE project_milestones SET position = ?, updated_at = ? WHERE id = ? AND project_id = ?").bind(index, stamp, marcoId, project.id)));
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "MILESTONES_REORDERED", `${state.actor.name} reordenou os marcos de ${project.name}.`, `projects/${code}`);
      return json({ ok: true });
    }
    const milestoneUpdate = url.pathname.match(/^\/api\/projects\/([^/]+)\/milestones\/([^/]+)$/);
    if (milestoneUpdate && request.method === "PUT") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem editar marcos.", 403);
      const code = decodeURIComponent(milestoneUpdate[1]); const milestoneId = decodeURIComponent(milestoneUpdate[2]);
      const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as { name?: string }; const name = String(input.name || "").trim(); if (!name) throw new ApiError("Informe o nome do marco.", 400);
      const milestone = await env.DB.prepare("SELECT id FROM project_milestones WHERE id = ? AND project_id = ?").bind(milestoneId, project.id).first<{ id: string }>(); if (!milestone) throw new ApiError("Marco não encontrado.", 404);
      const normalize = (value: string) => value.toLocaleLowerCase("pt-BR").replace(/[\s-]+/g, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/^producao$/, "emproducao");
      const all = await env.DB.prepare("SELECT id, name FROM project_milestones WHERE project_id = ?").bind(project.id).all<{ id: string; name: string }>();
      if (all.results.some(item => item.id !== milestoneId && normalize(item.name) === normalize(name))) throw new ApiError("Já existe um marco com este nome.", 409);
      await env.DB.prepare("UPDATE project_milestones SET name = ?, updated_at = ? WHERE id = ? AND project_id = ?").bind(name, now(), milestoneId, project.id).run();
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "MILESTONE_UPDATED", `${state.actor.name} atualizou um marco em ${project.name}.`, `projects/${code}`); return json({ ok: true });
    }
    if (milestoneUpdate && request.method === "DELETE") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem excluir marcos.", 403);
      const code = decodeURIComponent(milestoneUpdate[1]); const milestoneId = decodeURIComponent(milestoneUpdate[2]);
      const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const milestone = await env.DB.prepare("SELECT id, name FROM project_milestones WHERE id = ? AND project_id = ?").bind(milestoneId, project.id).first<{ id: string; name: string }>(); if (!milestone) throw new ApiError("Marco não encontrado.", 404);
      await env.DB.batch([
        env.DB.prepare("UPDATE project_tasks SET milestone_id = NULL, updated_at = ? WHERE project_id = ? AND milestone_id = ?").bind(now(), project.id, milestoneId),
        env.DB.prepare("DELETE FROM project_milestones WHERE id = ? AND project_id = ?").bind(milestoneId, project.id),
      ]);
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "MILESTONE_DELETED", `${state.actor.name} excluiu o marco ${milestone.name} em ${project.name}.`, `projects/${code}`); return json({ ok: true });
    }
    const projectTasks = url.pathname.match(/^\/api\/projects\/([^/]+)\/tasks$/);
    if (projectTasks && request.method === "POST") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem adicionar tarefas.", 403);
      const code = decodeURIComponent(projectTasks[1]); const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as { title?: string; milestoneId?: string; owner?: string; plannedStart?: string; actualStart?: string; plannedEnd?: string; actualEnd?: string; dueDate?: string; priority?: string; blockers?: string; status?: string; dependsOn?: string }; const title = String(input.title || "").trim(); if (!title) throw new ApiError("Informe a atividade.", 400);
      const taskStatusPedido = String(input.status || "A iniciar"); if (!activityStatuses.has(taskStatusPedido)) throw new ApiError("Status da atividade inválido.", 400); const taskStatus = statusParaGravar(taskStatusPedido, input);
      checkDates(input as Record<string, unknown>, ["plannedStart", "plannedEnd", "actualStart", "actualEnd", "dueDate"]);
      if (input.milestoneId) { const milestone = await env.DB.prepare("SELECT id FROM project_milestones WHERE id = ? AND project_id = ?").bind(input.milestoneId, project.id).first<{ id: string }>(); if (!milestone) throw new ApiError("Marco inválido para este projeto.", 400); }
      // Rede lenta e duplo clique chegam aqui como dois POSTs idênticos; o
      // segundo é ignorado em vez de virar uma atividade repetida.
      const repetida = await env.DB.prepare("SELECT id FROM project_tasks WHERE project_id = ? AND title = ? AND IFNULL(milestone_id, '') = IFNULL(?, '') AND created_at > ?").bind(project.id, title, input.milestoneId || null, now() - 15000).first<{ id: string }>();
      if (repetida) return json({ ok: true, duplicate: true });
      // A atividade-mãe precisa existir no mesmo projeto; e nada de apontar
      // para si mesma, que seria um vínculo sem sentido.
      let dependsOn: string | null = String(input.dependsOn || "").trim() || null;
      if (dependsOn) {
        const mae = await env.DB.prepare("SELECT id FROM project_tasks WHERE id = ? AND project_id = ?").bind(dependsOn, project.id).first<{ id: string }>();
        if (!mae) throw new ApiError("Atividade dependente não encontrada neste projeto.", 400);
      }
      const position = await env.DB.prepare("SELECT COUNT(*) AS total FROM project_tasks WHERE project_id = ?").bind(project.id).first<{ total: number }>();
      await env.DB.prepare("INSERT INTO project_tasks (id, project_id, milestone_id, title, owner, planned_start, actual_start, planned_end, actual_end, due_date, priority, blockers, status, position, depends_on, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id(), project.id, input.milestoneId || null, title, input.owner || null, input.plannedStart || null, input.actualStart || null, input.plannedEnd || input.dueDate || null, input.actualEnd || null, input.dueDate || input.plannedEnd || null, input.priority || null, input.blockers || null, taskStatus, Number(position?.total || 0), dependsOn, now(), now()).run();
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "TASK_CREATED", `${state.actor.name} adicionou uma atividade em ${project.name}.`, `projects/${code}`);
      await notify(env, state.actor, [String(input.owner || "")], "ACTIVITY_ASSIGNED", `${state.actor.name} atribuiu a você a atividade "${title}", no projeto "${project.name}".`, `projects/${code}`);
      return json({ ok: true }, 201);
    }
    // Precisa vir antes de taskUpdate: "/tasks/reorder" também casa com aquela rota.
    const taskReorder = url.pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/reorder$/);
    if (taskReorder && request.method === "PUT") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem reordenar atividades.", 403);
      const code = decodeURIComponent(taskReorder[1]); const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as { order?: unknown };
      const order = Array.isArray(input.order) ? input.order.map(String) : [];
      if (!order.length) throw new ApiError("Informe a nova ordem das atividades.", 400);
      const rows = await env.DB.prepare("SELECT id FROM project_tasks WHERE project_id = ?").bind(project.id).all<{ id: string }>();
      const known = new Set((rows.results || []).map(row => row.id));
      // Tarefas da equipe presas a um marco entram na mesma lista de ordem, e
      // guardam a posição na coluna delas — o índice é o mesmo para as duas.
      const equipe = await env.DB.prepare("SELECT id FROM team_tasks WHERE project_id = ? AND milestone_id IS NOT NULL").bind(project.id).all<{ id: string }>();
      const daEquipe = new Set((equipe.results || []).map(row => row.id));
      if (order.some(taskId => !known.has(taskId) && !daEquipe.has(taskId))) throw new ApiError("Atividade fora deste projeto.", 400);
      const stamp = now();
      await env.DB.batch(order.map((taskId, index) => daEquipe.has(taskId)
        ? env.DB.prepare("UPDATE team_tasks SET project_position = ?, updated_at = ? WHERE id = ? AND project_id = ?").bind(index, stamp, taskId, project.id)
        : env.DB.prepare("UPDATE project_tasks SET position = ?, updated_at = ? WHERE id = ? AND project_id = ?").bind(index, stamp, taskId, project.id)));
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "TASK_REORDERED", `${state.actor.name} reordenou as atividades em ${project.name}.`, `projects/${code}`); return json({ ok: true });
    }
    const taskUpdate = url.pathname.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
    if (taskUpdate && request.method === "PUT") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem editar atividades.", 403);
      const code = decodeURIComponent(taskUpdate[1]); const taskId = decodeURIComponent(taskUpdate[2]); const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as { title?: string; milestoneId?: string; owner?: string; plannedStart?: string; actualStart?: string; plannedEnd?: string; actualEnd?: string; priority?: string; blockers?: string; status?: string };
      const title = String(input.title || "").trim(); const taskStatusPedido = String(input.status || "A iniciar"); if (!title || !activityStatuses.has(taskStatusPedido)) throw new ApiError("Revise os dados obrigatórios da atividade.", 400); let taskStatus = statusParaGravar(taskStatusPedido, input, false);
      checkDates(input as Record<string, unknown>, ["plannedStart", "plannedEnd", "actualStart", "actualEnd", "dueDate"]);
      if (input.milestoneId) { const milestone = await env.DB.prepare("SELECT id FROM project_milestones WHERE id = ? AND project_id = ?").bind(input.milestoneId, project.id).first<{ id: string }>(); if (!milestone) throw new ApiError("Marco inválido para este projeto.", 400); }
      const existing = await env.DB.prepare("SELECT id, actual_end FROM project_tasks WHERE id = ? AND project_id = ?").bind(taskId, project.id).first<{ id: string; actual_end: string | null }>(); if (!existing) throw new ApiError("Atividade não encontrada.", 404);
      // Data de término real preenchida agora (antes estava vazia): a atividade fica concluída.
      if (!String(existing.actual_end || "").trim() && String(input.actualEnd || "").trim()) taskStatus = "Concluído";
      // A atividade-mãe precisa existir no mesmo projeto; e nada de apontar
      // para si mesma, que seria um vínculo sem sentido.
      let dependsOn: string | null = String(input.dependsOn || "").trim() || null;
      if (dependsOn) {
        if (dependsOn === taskId) throw new ApiError("Uma atividade não pode depender dela mesma.", 400);
        const mae = await env.DB.prepare("SELECT id FROM project_tasks WHERE id = ? AND project_id = ?").bind(dependsOn, project.id).first<{ id: string }>();
        if (!mae) throw new ApiError("Atividade dependente não encontrada neste projeto.", 400);
      }
      await env.DB.prepare("UPDATE project_tasks SET milestone_id = ?, title = ?, owner = ?, planned_start = ?, actual_start = ?, planned_end = ?, actual_end = ?, due_date = ?, priority = ?, blockers = ?, status = ?, depends_on = ?, updated_at = ? WHERE id = ? AND project_id = ?").bind(input.milestoneId || null, title, input.owner || null, input.plannedStart || null, input.actualStart || null, input.plannedEnd || null, input.actualEnd || null, input.plannedEnd || null, input.priority || null, input.blockers || null, taskStatus, dependsOn, now(), taskId, project.id).run();
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "TASK_UPDATED", `${state.actor.name} atualizou uma atividade em ${project.name}.`, `projects/${code}`);
      await notify(env, state.actor, [String(input.owner || "")], "ACTIVITY_ASSIGNED", `${state.actor.name} atribuiu a você a atividade "${title}", no projeto "${project.name}".`, `projects/${code}`);
      return json({ ok: true });
    }
    if (taskUpdate && request.method === "DELETE") {
      sameOrigin(request); if (!state.admin) throw new ApiError("Apenas administradores podem excluir atividades.", 403);
      const code = decodeURIComponent(taskUpdate[1]); const taskId = decodeURIComponent(taskUpdate[2]); const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const result = await env.DB.prepare("DELETE FROM project_tasks WHERE id = ? AND project_id = ?").bind(taskId, project.id).run(); if (!result.meta.changes) throw new ApiError("Atividade não encontrada.", 404);
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "TASK_DELETED", `${state.actor.name} excluiu uma atividade em ${project.name}.`, `projects/${code}`); return json({ ok: true });
    }
    /* ---------- Assistente: perguntas sobre os dados cadastrados ----------
       Roda na IA da própria Cloudflare, na mesma infraestrutura que já hospeda
       o banco. Nada é enviado para fora nem gravado: a conversa existe só
       durante a requisição. Exige sessão aprovada, como todo o resto. */
    if (url.pathname === "/api/assistant" && request.method === "POST") {
      sameOrigin(request);
      if (!env.AI) throw new ApiError("O assistente não está disponível nesta instalação.", 503);
      const corpo = await request.json() as { question?: unknown; history?: unknown };
      const pergunta = String(corpo.question || "").trim().slice(0, 500);
      if (!pergunta) throw new ApiError("Escreva uma pergunta.", 400);
      // O histórico vem do navegador só para dar continuidade à conversa
      // ("e o dele?"). Não é lido do banco nem gravado em lugar nenhum.
      const historico = Array.isArray(corpo.history)
        ? (corpo.history as any[]).slice(-6).map(item => ({ role: String(item?.role || ""), content: String(item?.content || "") }))
        : [];

      let saida;
      try {
        saida = await responder(env.AI, env.DB, pergunta, historico);
      } catch (erro) {
        const texto = String((erro as any)?.message || erro);
        // A conta usa a cota gratuita do Workers AI, que zera todo dia.
        if (/neuron|quota|limit|3040|4006/i.test(texto)) throw new ApiError("A cota diária do assistente acabou. Ele volta a responder amanhã.", 429);
        throw new ApiError("O assistente não conseguiu responder agora. Tente novamente.", 502);
      }
      // Registra apenas que houve uma consulta — sem a pergunta e sem a resposta.
      await audit(env, state.actor.email, "ASSISTANT_QUERY", null);
      return json({ answer: saida.answer });
    }

    /* ---------- LECOMs de uma jornada ----------
       Vincular ou desvincular sem passar pelo cadastro inteiro: a tela de
       jornada precisa disso em um clique. */
    const journeyLecoms = url.pathname.match(/^\/api\/projects\/([^/]+)\/lecoms$/);
    if (journeyLecoms && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar jornadas.", 403);
      const codigo = decodeURIComponent(journeyLecoms[1]);
      const jornada = await env.DB.prepare("SELECT id, name, kind FROM project_records WHERE code = ?").bind(codigo).first<{ id: string; name: string; kind: string }>();
      if (!jornada) throw new ApiError("Jornada não encontrada.", 404);
      if (jornada.kind !== "journey") throw new ApiError("Este registro não é uma jornada.", 400);
      const corpo = await request.json() as { lecoms?: unknown };
      await sincronizarLecoms(env, jornada.id, corpo.lecoms);
      await activity(env, state.actor, "PROJECT_UPDATED", `${state.actor.name} atualizou os LECOMs da jornada ${jornada.name}.`, `projects/${codigo}`);
      const jornadasAjustadas = await reconciliarJornadas(env, state.actor);
      return json({ ok: true, jornadasAjustadas });
    }
    /* ---------- Anexos do projeto ----------
       Lista de links, guardada como JSON na própria linha do projeto. */
    const projectAttachments = url.pathname.match(/^\/api\/projects\/([^/]+)\/attachments$/);
    if (projectAttachments && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar anexos.", 403);
      const code = decodeURIComponent(projectAttachments[1]);
      const alvo = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>();
      if (!alvo) throw new ApiError("Projeto não encontrado.", 404);
      const entrada = await request.json() as { links?: unknown };
      const brutos = Array.isArray(entrada.links) ? entrada.links : [];
      if (brutos.length > 20) throw new ApiError("Limite de 20 links por projeto.", 400);
      const limpos = brutos.map((item: any) => ({ title: String(item?.title || "").trim().slice(0, 120), url: linkSeguro(item?.url ?? item) })).filter(item => item.url);
      await env.DB.prepare("UPDATE project_records SET attachments = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(limpos), now(), alvo.id).run();
      await tocarRegistro(env, "project_records", alvo.id, state.actor);
      await activity(env, state.actor, "PROJECT_ATTACHMENTS", `${state.actor.name} atualizou os anexos de ${alvo.name}.`, `projects/${code}`);
      return json({ ok: true, links: limpos });
    }

    const projectReport = url.pathname.match(/^\/api\/projects\/([^/]+)\/status-report$/);
    if (projectReport && request.method === "PUT") {
      sameOrigin(request);
      // Corporativo é somente leitura na plataforma inteira, com uma exceção:
      // pode gravar "Observações e deliberações" — e apenas esse campo.
      const corporate = state.record?.role === "CORPORATE";
      if (!state.admin && !corporate) throw new ApiError("Apenas administradores podem editar o status report.", 403);
      const code = decodeURIComponent(projectReport[1]); const project = await env.DB.prepare("SELECT id, name FROM project_records WHERE code = ?").bind(code).first<{ id: string; name: string }>(); if (!project) throw new ApiError("Projeto não encontrado.", 404);
      const input = await request.json() as { executionPlan?: string; risks?: string; nextActivities?: string; observations?: string };
      const current = await env.DB.prepare("SELECT execution_plan, risks, next_activities, observations FROM project_status_reports WHERE project_id = ?").bind(project.id).first<{ execution_plan: string; risks: string; next_activities: string; observations: string }>();
      // Ignora silenciosamente os demais campos vindos de um Corporativo, para
      // que um payload adulterado não consiga alterar o restante do relatório.
      const executionPlan = state.admin ? String(input.executionPlan || "") : String(current?.execution_plan || "");
      const risks = state.admin ? String(input.risks || "") : String(current?.risks || "");
      const nextActivities = state.admin ? String(input.nextActivities || "") : String(current?.next_activities || "");
      const observations = String(input.observations ?? current?.observations ?? "");
      await env.DB.prepare("INSERT INTO project_status_reports (id, project_id, execution_plan, risks, next_activities, observations, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET execution_plan = excluded.execution_plan, risks = excluded.risks, next_activities = excluded.next_activities, observations = excluded.observations, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(id(), project.id, executionPlan, risks, nextActivities, observations, now(), state.actor.userId).run();
      await tocarRegistro(env, "project_records", project.id, state.actor);
      await activity(env, state.actor, "STATUS_REPORT", `${state.actor.name} atualizou ${state.admin ? "o status report" : "as observações e deliberações"} de ${project.name}.`, `projects/${code}`); return json({ ok: true });
    }
    if (url.pathname === "/api/notifications" && request.method === "GET") {
      const desde = now() - 15 * 24 * 60 * 60 * 1000;
      const events = await env.DB.prepare("SELECT a.id, a.actor_name, a.actor_email, a.type, a.message, a.target, a.created_at, r.id AS read_id FROM activity_log a LEFT JOIN notification_reads r ON r.activity_id = a.id AND r.platform_user_id = ? WHERE a.created_at >= " + desde + " ORDER BY a.created_at DESC LIMIT 120").bind(state.actor.userId).all<{ id: string; actor_name: string; actor_email: string; type: string; message: string; target: string | null; created_at: number; read_id: string | null }>();
      const items = events.results.map(event => ({ id: event.id, actor: { name: event.actor_name, email: event.actor_email }, type: event.type, message: event.message, target: event.target, createdAt: event.created_at, read: Boolean(event.read_id) }));
      return json({ items, unread: items.filter(item => !item.read).length });
    }
    if (url.pathname === "/api/notifications/mine" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT id, actor_name, type, message, target, created_at, read_at FROM user_notifications WHERE recipient_email = ? ORDER BY created_at DESC LIMIT 80").bind(state.actor.email).all<{ id: string; actor_name: string; type: string; message: string; target: string | null; created_at: number; read_at: number | null }>();
      const items = rows.results.map(row => ({ id: row.id, actor: row.actor_name, type: row.type, message: row.message, target: row.target, createdAt: row.created_at, read: Boolean(row.read_at) }));
      return json({ items, unread: items.filter(item => !item.read).length });
    }
    if (url.pathname === "/api/notifications/mine/read" && request.method === "POST") {
      sameOrigin(request);
      await env.DB.prepare("UPDATE user_notifications SET read_at = ? WHERE recipient_email = ? AND read_at IS NULL").bind(now(), state.actor.email).run();
      return json({ ok: true });
    }
    if (url.pathname === "/api/notifications/read" && request.method === "POST") {
      sameOrigin(request);
      const body = await request.json().catch(() => ({})) as { ids?: string[]; all?: boolean };
      const unread = await env.DB.prepare("SELECT a.id FROM activity_log a LEFT JOIN notification_reads r ON r.activity_id = a.id AND r.platform_user_id = ? WHERE r.id IS NULL ORDER BY a.created_at DESC LIMIT 100").bind(state.actor.userId).all<{ id: string }>();
      const requested = body.all ? unread.results.map(item => item.id) : (body.ids || []).filter(item => unread.results.some(event => event.id === item));
      if (requested.length) await env.DB.batch(requested.map(activityId => env.DB.prepare("INSERT OR IGNORE INTO notification_reads (id, activity_id, platform_user_id, read_at) VALUES (?, ?, ?, ?)").bind(id(), activityId, state.actor.userId, now())));
      return json({ ok: true });
    }
    if (url.pathname === "/api/users/active" && request.method === "GET") {
      // A tela usa esta lista para pôr o rosto de quem responde pelo registro,
      // então ela precisa do id (endereço da foto) e de saber se há foto.
      const comFotoAtiva = await env.DB.prepare("SELECT user_id FROM user_photos").all<{ user_id: string }>();
      const temFotoAtiva = new Set((comFotoAtiva.results || []).map((linha: { user_id: string }) => linha.user_id));
      const users = await env.DB.prepare("SELECT id, display_name, email FROM portal_users WHERE status = 'APPROVED' ORDER BY display_name COLLATE NOCASE ASC").all<{ id: string; display_name: string; email: string }>();
      return json({ items: users.results.map(user => ({ id: user.id, name: user.display_name, email: user.email, hasPhoto: temFotoAtiva.has(user.id) })) });
    }
    if (url.pathname === "/api/team-tasks" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT t.*, p.name AS project_name, p.code AS project_code, p.lecom AS project_lecom, m.name AS milestone_name, (SELECT COUNT(*) FROM team_subtasks s WHERE s.task_id = t.id AND s.parent_subtask_id IS NULL AND s.status <> 'Cancelado') AS sub_total, (SELECT COUNT(*) FROM team_subtasks s WHERE s.task_id = t.id AND s.parent_subtask_id IS NULL AND s.status = 'Concluído') AS sub_done FROM team_tasks t LEFT JOIN project_records p ON p.id = t.project_id LEFT JOIN project_milestones m ON m.id = t.milestone_id ORDER BY t.created_at DESC").all<TeamTaskRow>();
      const autoresDasTarefas = await autoresPorId(env);
      return json({ items: rows.results.map((row: TeamTaskRow) => mapTeamTask(row, autoresDasTarefas)), canEdit: state.admin });
    }
    if (url.pathname === "/api/team-tasks" && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar tarefas.", 403);
      const input = await request.json() as Record<string, unknown>;
      const fields = teamTaskFields(input, await boardStatusLabels(env, "tasks"));
      fields.projectId = await resolveProjectId(env, fields.projectId);
      const taskId = id(); const created = now(); const codigoTarefa = `TAR-${taskId.slice(0, 8).toUpperCase()}`;
      await env.DB.prepare("INSERT INTO team_tasks (id, code, title, description, owner, priority, status, project_id, milestone_id, journey_id, journey_milestone, planned_start, actual_start, planned_end, actual_end, deliveries, observations, risks, blockers, data, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(taskId, codigoTarefa, fields.title, fields.description, fields.owner, fields.priority, fields.status, fields.projectId, fields.milestoneId, fields.journeyId, fields.journeyMilestone, fields.plannedStart, fields.actualStart, fields.plannedEnd, fields.actualEnd, fields.deliveries, fields.observations, fields.risks, fields.blockers, fields.data, created, created, state.actor.userId, state.actor.userId).run();
      await activity(env, state.actor, "TEAM_TASK_CREATED", `${state.actor.name} criou a tarefa ${fields.title}.`, "tasks");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "TASK_ASSIGNED", `${state.actor.name} atribuiu a você a tarefa "${fields.title}".`, "tasks");
      return json({ ok: true, code: codigoTarefa }, 201);
    }
    // Uma tarefa com suas subtarefas: alimenta a tela de acompanhamento.
    const teamTaskDetail = url.pathname.match(/^\/api\/team-tasks\/([^/]+)\/detail$/);
    if (teamTaskDetail && request.method === "GET") {
      const code = decodeURIComponent(teamTaskDetail[1]);
      const row = await env.DB.prepare("SELECT t.*, p.name AS project_name, p.code AS project_code, p.lecom AS project_lecom, m.name AS milestone_name FROM team_tasks t LEFT JOIN project_records p ON p.id = t.project_id LEFT JOIN project_milestones m ON m.id = t.milestone_id WHERE t.code = ?").bind(code).first<TeamTaskRow>();
      if (!row) throw new ApiError("Tarefa não encontrada.", 404);
      const subs = await env.DB.prepare("SELECT * FROM team_subtasks WHERE task_id = ? ORDER BY position, created_at").bind(row.id).all<SubtaskRow>();
      const autoresTarefa = await autoresPorId(env);
      return json({ task: { ...mapTeamTask(row, autoresTarefa), updatedByName: nomeDoAutor(autoresTarefa, row.updated_by) }, subtasks: subs.results.map(mapSubtask), canEdit: state.admin });
    }
    const subtaskCollection = url.pathname.match(/^\/api\/team-tasks\/([^/]+)\/subtasks$/);
    if (subtaskCollection && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem adicionar subtarefas.", 403);
      const parent = await env.DB.prepare("SELECT id, title FROM team_tasks WHERE code = ?").bind(decodeURIComponent(subtaskCollection[1])).first<{ id: string; title: string }>();
      if (!parent) throw new ApiError("Tarefa não encontrada.", 404);
      const fields = subtaskFields(await request.json() as Record<string, unknown>);
      const position = await env.DB.prepare("SELECT COUNT(*) AS total FROM team_subtasks WHERE task_id = ? AND parent_subtask_id IS NULL").bind(parent.id).first<{ total: number }>();
      const stamp = now();
      await env.DB.prepare("INSERT INTO team_subtasks (id, task_id, title, priority, status, owner, planned_start, actual_start, planned_end, actual_end, data, depends_on, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id(), parent.id, fields.title, fields.priority, fields.status, fields.owner, fields.plannedStart, fields.actualStart, fields.plannedEnd, fields.actualEnd, fields.data, fields.dependsOn, Number(position?.total || 0), stamp, stamp).run();
      await tocarRegistro(env, "team_tasks", parent.id, state.actor);
      await activity(env, state.actor, "SUBTASK_CREATED", `${state.actor.name} adicionou uma subtarefa em ${parent.title}.`, "tasks");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "SUBTASK_ASSIGNED", `${state.actor.name} atribuiu a você a subtarefa "${fields.title}", da tarefa "${parent.title}".`, "tasks");
      return json({ ok: true }, 201);
    }
    const subtaskItem = url.pathname.match(/^\/api\/team-tasks\/([^/]+)\/subtasks\/([^/]+)$/);
    if (subtaskItem && (request.method === "PUT" || request.method === "DELETE")) {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar subtarefas.", 403);
      const parent = await env.DB.prepare("SELECT id, title FROM team_tasks WHERE code = ?").bind(decodeURIComponent(subtaskItem[1])).first<{ id: string; title: string }>();
      if (!parent) throw new ApiError("Tarefa não encontrada.", 404);
      const subId = decodeURIComponent(subtaskItem[2]);
      const existing = await env.DB.prepare("SELECT id, data FROM team_subtasks WHERE id = ? AND task_id = ?").bind(subId, parent.id).first<{ id: string; data: string | null }>();
      if (!existing) throw new ApiError("Subtarefa não encontrada.", 404);
      if (request.method === "DELETE") {
        // As Ações moram penduradas na subtarefa; sem isso ficariam órfãs na tabela.
        await env.DB.prepare("DELETE FROM team_subtasks WHERE parent_subtask_id = ?").bind(subId).run();
        await env.DB.prepare("DELETE FROM team_subtasks WHERE id = ?").bind(subId).run();
      await tocarRegistro(env, "team_tasks", parent.id, state.actor);
        await activity(env, state.actor, "SUBTASK_DELETED", `${state.actor.name} excluiu uma subtarefa de ${parent.title}.`, "tasks");
        return json({ ok: true });
      }
      const fields = subtaskFields(await request.json() as Record<string, unknown>);
      // O que já estava guardado (ex.: notas de quando era tarefa) continua; só
      // os responsáveis são trocados.
      let dadosAtuais: Record<string, unknown> = {};
      try { dadosAtuais = JSON.parse(existing.data || "{}") || {}; } catch { dadosAtuais = {}; }
      fields.data = JSON.stringify({ ...dadosAtuais, ...JSON.parse(fields.data) });
      await env.DB.prepare("UPDATE team_subtasks SET title = ?, priority = ?, status = ?, owner = ?, planned_start = ?, actual_start = ?, planned_end = ?, actual_end = ?, data = ?, depends_on = ?, updated_at = ? WHERE id = ?")
        // Uma subtarefa nao pode depender dela mesma.
        .bind(fields.title, fields.priority, fields.status, fields.owner, fields.plannedStart, fields.actualStart, fields.plannedEnd, fields.actualEnd, fields.data, fields.dependsOn === subId ? null : fields.dependsOn, now(), subId).run();
      await tocarRegistro(env, "team_tasks", parent.id, state.actor);
      await activity(env, state.actor, "SUBTASK_UPDATED", `${state.actor.name} atualizou uma subtarefa de ${parent.title}.`, "tasks");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "SUBTASK_ASSIGNED", `${state.actor.name} atribuiu a você a subtarefa "${fields.title}", da tarefa "${parent.title}".`, "tasks");
      return json({ ok: true });
    }
    // Observações e impedimentos são editados na tela de acompanhamento.
    const teamTaskNotes = url.pathname.match(/^\/api\/team-tasks\/([^/]+)\/notes$/);
    if (teamTaskNotes && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar tarefas.", 403);
      const target = await env.DB.prepare("SELECT id, title FROM team_tasks WHERE code = ?").bind(decodeURIComponent(teamTaskNotes[1])).first<{ id: string; title: string }>();
      if (!target) throw new ApiError("Tarefa não encontrada.", 404);
      const input = await request.json() as { observations?: unknown; blockers?: unknown; nextActivities?: unknown; acceptanceLink?: unknown };
      await env.DB.prepare("UPDATE team_tasks SET observations = ?, blockers = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(String(input.observations || "").trim(), String(input.blockers || "").trim(), now(), state.actor.userId, target.id).run();
      await activity(env, state.actor, "TEAM_TASK_UPDATED", `${state.actor.name} atualizou o acompanhamento de ${target.title}.`, "tasks");
      return json({ ok: true });
    }
    /* ---------- Trazer uma tarefa já cadastrada para dentro de outra ----------
       A tarefa escolhida vira subtarefa da tarefa principal e sai da lista de
       tarefas. As subtarefas que ela tinha continuam existindo, agora como
       Ações penduradas nessa nova subtarefa — nada é recriado, só muda de pai,
       então status, responsável e datas seguem intactos.

       A tarefa tem campos que a subtarefa não tem (descrição, observações,
       riscos, impedimentos, entregas). Em vez de descartá-los, eles viajam em
       data.notas e a janela de edição da subtarefa mostra o bloco de origem. */
    const teamTaskAbsorb = url.pathname.match(/^\/api\/team-tasks\/([^/]+)\/absorb$/);
    if (teamTaskAbsorb && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem reorganizar tarefas.", 403);
      const destino = await env.DB.prepare("SELECT id, code, title FROM team_tasks WHERE code = ?").bind(decodeURIComponent(teamTaskAbsorb[1])).first<{ id: string; code: string; title: string }>();
      if (!destino) throw new ApiError("Tarefa não encontrada.", 404);

      const corpoAbsorve = await request.json() as Record<string, unknown>;
      const codigos = (Array.isArray(corpoAbsorve.codes) ? corpoAbsorve.codes : []).map(String).map(item => item.trim()).filter(Boolean).slice(0, 50);
      if (!codigos.length) throw new ApiError("Escolha ao menos uma tarefa.", 400);
      if (codigos.includes(destino.code)) throw new ApiError("Uma tarefa não pode virar subtarefa dela mesma.", 400);

      let posicao = Number((await env.DB.prepare("SELECT COUNT(*) AS total FROM team_subtasks WHERE task_id = ? AND parent_subtask_id IS NULL").bind(destino.id).first<{ total: number }>())?.total || 0);
      const trazidas: string[] = [];

      for (const codigo of codigos) {
        const origem = await env.DB.prepare("SELECT * FROM team_tasks WHERE code = ?").bind(codigo).first<TeamTaskRow>();
        if (!origem) throw new ApiError(`Tarefa ${codigo} não encontrada.`, 404);

        // Trazer uma tarefa cujas subtarefas já têm Ações criaria um quarto
        // nível, que a tela não sabe mostrar. Melhor recusar e dizer o motivo
        // do que achatar a hierarquia em silêncio.
        const netas = await env.DB.prepare("SELECT COUNT(*) AS total FROM team_subtasks WHERE parent_subtask_id IN (SELECT id FROM team_subtasks WHERE task_id = ? AND parent_subtask_id IS NULL)").bind(origem.id).first<{ total: number }>();
        if (Number(netas?.total || 0) > 0) throw new ApiError(`A tarefa ${codigo} tem subtarefas que já possuem Ações. Traga primeiro essas subtarefas para outro lugar.`, 400);

        let extraOrigem: Record<string, any> = {};
        try { extraOrigem = JSON.parse(origem.data || "{}"); } catch { /* o resto do registro continua legível */ }
        const donos = Array.isArray(extraOrigem.owners) && extraOrigem.owners.length
          ? extraOrigem.owners.filter(Boolean).map(String)
          : (origem.owner ? origem.owner.split(",").map((parte: string) => parte.trim()).filter(Boolean) : []);

        const notas: Record<string, string> = {};
        if (origem.description) notas.description = origem.description;
        if (origem.observations) notas.observations = origem.observations;
        if (origem.risks) notas.risks = origem.risks;
        if (origem.blockers) notas.blockers = origem.blockers;
        if (origem.deliveries) notas.deliveries = origem.deliveries;

        const novaSubtarefa = id();
        const carimbo = now();
        await env.DB.prepare("INSERT INTO team_subtasks (id, task_id, parent_subtask_id, title, priority, status, owner, planned_start, actual_start, planned_end, actual_end, data, depends_on, position, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)")
          .bind(novaSubtarefa, destino.id, origem.title, teamTaskPriorities.has(origem.priority || "") ? origem.priority : "",
            statusDeSubtarefa(origem.status), donos.join(", "),
            origem.planned_start, origem.actual_start, origem.planned_end, origem.actual_end,
            JSON.stringify({ owners: donos, origem: { code: origem.code, title: origem.title }, notas: Object.keys(notas).length ? notas : undefined }),
            posicao, carimbo, carimbo).run();
        posicao += 1;

        // As subtarefas dela mudam de dono e de nível de uma vez só. Elas
        // mantêm o próprio id, então um vínculo de dependência entre irmãs
        // continua apontando para a linha certa.
        await env.DB.prepare("UPDATE team_subtasks SET task_id = ?, parent_subtask_id = ?, updated_at = ? WHERE task_id = ? AND parent_subtask_id IS NULL")
          .bind(destino.id, novaSubtarefa, carimbo, origem.id).run();

        await apagarEvidenciaDoRegistro(env, origem.id);
        await env.DB.prepare("DELETE FROM team_tasks WHERE id = ?").bind(origem.id).run();
        trazidas.push(origem.title);
      }

      await activity(env, state.actor, "TEAM_TASK_ABSORBED", `${state.actor.name} trouxe ${trazidas.length} tarefa(s) para dentro de ${destino.title}: ${trazidas.join("; ")}.`, "tasks");
      return json({ ok: true, quantas: trazidas.length });
    }

    const teamTask = url.pathname.match(/^\/api\/team-tasks\/([^/]+)$/);
    if (teamTask && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar tarefas.", 403);
      const code = decodeURIComponent(teamTask[1]);
      const existing = await env.DB.prepare("SELECT * FROM team_tasks WHERE code = ?").bind(code).first<TeamTaskRow & { created_at: number }>();
      if (!existing) throw new ApiError("Tarefa não encontrada.", 404);
      const corpoTarefa = await request.json() as Record<string, unknown>;
      const fields = teamTaskFields(corpoTarefa, await boardStatusLabels(env, "tasks"), existing);
      fields.projectId = await resolveProjectId(env, fields.projectId);
      await ajustarPrazoEvidencia(env, "tasks", existing.id, fields.status);
      await env.DB.prepare("UPDATE team_tasks SET title = ?, description = ?, owner = ?, priority = ?, status = ?, project_id = ?, milestone_id = ?, journey_id = ?, journey_milestone = ?, planned_start = ?, actual_start = ?, planned_end = ?, actual_end = ?, deliveries = ?, observations = ?, risks = ?, blockers = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(fields.title, fields.description, fields.owner, fields.priority, fields.status, fields.projectId, fields.milestoneId, fields.journeyId, fields.journeyMilestone, fields.plannedStart, fields.actualStart, fields.plannedEnd, fields.actualEnd, fields.deliveries, fields.observations, fields.risks, fields.blockers, fields.data, now(), state.actor.userId, existing.id).run();
      // Corrigir a data de criacao troca so o DIA e preserva hora, minuto e
      // segundo do registro. Achatar o horario jogava o card para fora da
      // ordem, que e justamente o que essa data serve para definir.
      const criadoEm = String(corpoTarefa.createdAt || "").slice(0, 10);
      if (criadoEm) {
        checkDates({ createdAt: criadoEm }, ["createdAt"]);
        const atual = Number(existing.created_at) || now();
        const horaDoDia = ((atual % 86400000) + 86400000) % 86400000;
        const alvo = Date.parse(criadoEm + "T00:00:00Z") + horaDoDia;
        // Mesmo dia significa que nada mudou: nao mexe no registro.
        if (Math.floor(alvo / 86400000) !== Math.floor(atual / 86400000)) {
          await env.DB.prepare("UPDATE team_tasks SET created_at = ? WHERE id = ?").bind(alvo, existing.id).run();
        }
      }
      await activity(env, state.actor, "TEAM_TASK_UPDATED", `${state.actor.name} atualizou a tarefa ${fields.title}.`, "tasks");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "TASK_UPDATED", `${state.actor.name} atualizou a tarefa "${fields.title}", sob sua responsabilidade.`, "tasks");
      return json({ ok: true });
    }
    if (teamTask && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem excluir tarefas.", 403);
      const code = decodeURIComponent(teamTask[1]);
      const target = await env.DB.prepare("SELECT id, title FROM team_tasks WHERE code = ?").bind(code).first<{ id: string; title: string }>();
      if (!target) throw new ApiError("Tarefa não encontrada.", 404);
      await env.DB.prepare("DELETE FROM team_subtasks WHERE task_id = ?").bind(target.id).run();
      await apagarEvidenciaDoRegistro(env, target.id);
      await env.DB.prepare("DELETE FROM team_tasks WHERE id = ?").bind(target.id).run();
      await activity(env, state.actor, "TEAM_TASK_DELETED", `${state.actor.name} excluiu a tarefa ${target.title}.`, "tasks");
      return json({ ok: true });
    }
    /* ---------- Colunas dos quadros Kanban (Tarefas e Criticidades) ----------
       A lista completa mora aqui, não só o que foi adicionado depois — assim
       ordem e nome de todas as colunas vêm de um único lugar. */
    const boardStatusCollection = url.pathname.match(/^\/api\/board-statuses\/(tasks|critical|incidents|requests)$/);
    if (boardStatusCollection && request.method === "GET") {
      const board = boardStatusCollection[1] as BoardName;
      const rows = await env.DB.prepare("SELECT id, label, position FROM board_statuses WHERE board = ? ORDER BY position").bind(board).all<{ id: string; label: string; position: number }>();
      return json({ items: rows.results || [] });
    }
    if (boardStatusCollection && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem adicionar status.", 403);
      const board = boardStatusCollection[1] as BoardName;
      const label = String((await request.json() as { label?: string }).label || "").trim().slice(0, 40);
      if (!label) throw new ApiError("Informe o nome do status.", 400);
      const repetido = await env.DB.prepare("SELECT id FROM board_statuses WHERE board = ? AND label = ? COLLATE NOCASE").bind(board, label).first<{ id: string }>();
      if (repetido) throw new ApiError("Já existe um status com esse nome.", 400);
      const max = await env.DB.prepare("SELECT COALESCE(MAX(position), -1) AS maxPos FROM board_statuses WHERE board = ?").bind(board).first<{ maxPos: number }>();
      await env.DB.prepare("INSERT INTO board_statuses (id, board, label, position, created_at) VALUES (?, ?, ?, ?, ?)").bind(id(), board, label, Number(max?.maxPos ?? -1) + 1, now()).run();
      const boardNome = { tasks: "Tarefas", critical: "Criticidades", incidents: "Incidentes", requests: "Requisições" }[board] || board;
      await activity(env, state.actor, "BOARD_STATUS_CREATED", `${state.actor.name} adicionou o status "${label}" em ${boardNome}.`, board);
      return json({ ok: true }, 201);
    }
    const boardStatusReorder = url.pathname.match(/^\/api\/board-statuses\/(tasks|critical|incidents|requests)\/reorder$/);
    if (boardStatusReorder && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem reordenar os status.", 403);
      const board = boardStatusReorder[1] as BoardName;
      const order = ((await request.json() as { order?: unknown }).order || []) as string[];
      if (!Array.isArray(order) || !order.length) throw new ApiError("Informe a nova ordem dos status.", 400);
      const rows = await env.DB.prepare("SELECT id FROM board_statuses WHERE board = ?").bind(board).all<{ id: string }>();
      const known = new Set((rows.results || []).map(row => row.id));
      if (order.length !== known.size || order.some(sid => !known.has(sid))) throw new ApiError("Lista de status inconsistente.", 400);
      await env.DB.batch(order.map((sid, index) => env.DB.prepare("UPDATE board_statuses SET position = ? WHERE id = ? AND board = ?").bind(index, sid, board)));
      return json({ ok: true });
    }

    /* ---------- Calendário de entregas previstas ----------
       Uma consulta por espaço, já filtrada pelo intervalo que a tela pede,
       para não trazer o histórico inteiro a cada troca de mês. */
    const calendario = url.pathname.match(/^\/api\/calendar\/(projects|tasks|critical|incidents|requests)$/);
    if (calendario && request.method === "GET") {
      const espaco = calendario[1];
      const de = String(url.searchParams.get("from") || "").slice(0, 10);
      const ate = String(url.searchParams.get("to") || "").slice(0, 10);
      const valida = (texto: string) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(texto);
      if (!valida(de) || !valida(ate)) throw new ApiError("Intervalo de datas inválido.", 400);
      if (espaco === "projects") {
        const rows = await env.DB.prepare("SELECT COALESCE(t.planned_end, t.due_date) AS data, t.title, t.status, t.owner, p.name AS contexto, p.code AS codigo FROM project_tasks t JOIN project_records p ON p.id = t.project_id WHERE COALESCE(t.planned_end, t.due_date) BETWEEN ? AND ? ORDER BY data, t.title").bind(de, ate).all<{ data: string; title: string; status: string; owner: string; contexto: string; codigo: string }>();
        return json({ items: (rows.results || []).map(r => ({ date: r.data, title: r.title, status: r.status, owner: r.owner || "", context: r.contexto, code: r.codigo })) });
      }
      if (espaco === "tasks") {
        const rows = await env.DB.prepare("SELECT t.planned_end AS data, t.title, t.status, t.owner, p.name AS contexto, t.code AS codigo FROM team_tasks t LEFT JOIN project_records p ON p.id = t.project_id WHERE t.planned_end BETWEEN ? AND ? ORDER BY data, t.title").bind(de, ate).all<{ data: string; title: string; status: string; owner: string; contexto: string | null; codigo: string }>();
        return json({ items: (rows.results || []).map(r => ({ date: r.data, title: r.title, status: r.status, owner: r.owner || "", context: r.contexto || "", code: r.codigo })) });
      }
      if (espaco === "incidents" || espaco === "requests") {
        const kind = espaco === "incidents" ? "incident" : "request";
        const rows = await env.DB.prepare("SELECT t.due_at AS data, t.theme AS title, t.status, t.owner, t.ticket_code AS contexto, t.code AS codigo FROM service_tickets t WHERE t.kind = ? AND t.due_at BETWEEN ? AND ? ORDER BY data, t.theme").bind(kind, de, ate).all<{ data: string; title: string; status: string; owner: string; contexto: string; codigo: string }>();
        return json({ items: (rows.results || []).map(r => ({ date: r.data, title: r.title, status: r.status, owner: r.owner || "", context: r.contexto || "", code: r.codigo })) });
      }
      const rows = await env.DB.prepare("SELECT a.due_date AS data, a.title, a.status, a.owner, t.subject AS contexto, t.code AS codigo FROM critical_actions a JOIN critical_topics t ON t.id = a.topic_id WHERE a.due_date BETWEEN ? AND ? ORDER BY data, a.title").bind(de, ate).all<{ data: string; title: string; status: string; owner: string; contexto: string; codigo: string }>();
      return json({ items: (rows.results || []).map(r => ({ date: r.data, title: r.title, status: r.status, owner: r.owner || "", context: r.contexto, code: r.codigo })) });
    }

    /* ---------- Incidentes e Requisições (mesma estrutura, kind separa) ---------- */
    const ticketBoard = url.pathname.match(/^\/api\/tickets\/(incidents|requests)$/);
    if (ticketBoard && request.method === "GET") {
      const kind = ticketBoard[1] === "incidents" ? "incident" : "request";
      const rows = await env.DB.prepare("SELECT t.*, (SELECT COUNT(*) FROM ticket_updates u WHERE u.ticket_id = t.id AND u.status <> 'Cancelado') AS up_total, (SELECT COUNT(*) FROM ticket_updates u WHERE u.ticket_id = t.id AND u.status = 'Concluído') AS up_done, (SELECT c.code FROM critical_topics c WHERE c.id = t.critical_id) AS critical_code FROM service_tickets t WHERE t.kind = ? ORDER BY t.created_at DESC").bind(kind).all<TicketRow>();
      return json({ items: rows.results.map(mapTicket), canEdit: state.admin });
    }
    if (ticketBoard && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar registros.", 403);
      const kind = ticketBoard[1] === "incidents" ? "incident" : "request";
      const board = ticketBoard[1];
      const corpoNovo = await request.json() as Record<string, unknown>;
      const fields = ticketFields(corpoNovo, await boardStatusLabels(env, board));
      const ticketId = id(); const created = now();
      const codigoTicket = `${kind === "incident" ? "INC" : "REQ"}-${ticketId.slice(0, 8).toUpperCase()}`;
      // A exigência do Termo de Aceite é só do espaço de Incidentes.
      const termoNovo = termoDeAceiteDe(corpoNovo, { possui: "", link: "", justificativa: "" });
      const lecomNovo = lecomAssociadoDe(corpoNovo, { has: "", code: "" });
      if (board === "incidents" && fields.status === "Concluído") exigirTermoDeAceite("o incidente", termoNovo);
      await env.DB.prepare("INSERT INTO service_tickets (id, kind, code, ticket_code, theme, description, requester, occurred_at, systems, priority, status, owner, opened_at, due_at, concluded_at, observations, blockers, acceptance_link, acceptance_waiver, has_acceptance, status_report, lecom_assoc, lecom_assoc_code, data, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(ticketId, kind, codigoTicket, fields.ticketCode, fields.theme, fields.description, fields.requester, fields.occurredAt, fields.systems, fields.priority, fields.status, fields.owner, fields.openedAt, fields.dueAt, fields.concludedAt, "", "", termoNovo.link, termoNovo.justificativa, termoNovo.possui, statusReportDe(corpoNovo, ""), lecomNovo.has, lecomNovo.code, fields.data, created, created, state.actor.userId, state.actor.userId).run();
      // Incidente aberto ja concluido nao ganha as duas etapas: seria abrir
      // pendencia num card que ja terminou.
      if (board === "incidents" && fields.status !== "Concluído") await semearAtividadesDoIncidente(env, ticketId);
      if (marcadoComoCritico(corpoNovo.isCritical)) {
        await criarEspelhoCritico(env, state.actor, ticketId, board, fields);
        await activity(env, state.actor, "CRITICAL_CREATED", `${state.actor.name} abriu ${fields.theme} como demanda crítica.`, "critical");
      }
      const rotulo = kind === "incident" ? "o incidente" : "a requisição";
      const codigoDoChamado = codigoTicket;
      await activity(env, state.actor, "TICKET_CREATED", `${state.actor.name} abriu ${rotulo} ${fields.theme}.`, board);
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "TICKET_ASSIGNED", `${state.actor.name} atribuiu a você ${rotulo} "${fields.theme}".`, `${board}/${codigoTicket}`);
      return json({ ok: true, code: codigoDoChamado }, 201);
    }
    const ticketDetail = url.pathname.match(/^\/api\/tickets\/(incidents|requests)\/([^/]+)\/detail$/);
    if (ticketDetail && request.method === "GET") {
      const row = await env.DB.prepare("SELECT t.*, (SELECT COUNT(*) FROM ticket_updates u WHERE u.ticket_id = t.id AND u.status <> 'Cancelado') AS up_total, (SELECT COUNT(*) FROM ticket_updates u WHERE u.ticket_id = t.id AND u.status = 'Concluído') AS up_done, (SELECT c.code FROM critical_topics c WHERE c.id = t.critical_id) AS critical_code FROM service_tickets t WHERE t.code = ?").bind(decodeURIComponent(ticketDetail[2])).first<TicketRow>();
      if (!row) throw new ApiError("Registro não encontrado.", 404);
      const updates = await env.DB.prepare("SELECT * FROM ticket_updates WHERE ticket_id = ? ORDER BY position, created_at").bind(row.id).all<UpdateRow>();
      const autoresChamado = await autoresPorId(env);
      return json({ ticket: { ...mapTicket(row), updatedByName: nomeDoAutor(autoresChamado, row.updated_by) }, updates: updates.results.map(mapUpdate), canEdit: state.admin });
    }
    const updateCollection = url.pathname.match(/^\/api\/tickets\/(incidents|requests)\/([^/]+)\/updates$/);
    if (updateCollection && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem adicionar atualizações.", 403);
      const parent = await env.DB.prepare("SELECT id, theme, kind FROM service_tickets WHERE code = ?").bind(decodeURIComponent(updateCollection[2])).first<{ id: string; theme: string; kind: string }>();
      if (!parent) throw new ApiError("Registro não encontrado.", 404);
      const fields = ticketUpdateFields(await request.json() as Record<string, unknown>);
      const position = await env.DB.prepare("SELECT COUNT(*) AS total FROM ticket_updates WHERE ticket_id = ?").bind(parent.id).first<{ total: number }>();
      const stamp = now();
      await env.DB.prepare("INSERT INTO ticket_updates (id, ticket_id, title, description, owner, status, start_date, end_date, notes, data, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id(), parent.id, fields.title, fields.description, fields.owner, fields.status, fields.startDate, fields.endDate, fields.notes, fields.data, Number(position?.total || 0), stamp, stamp).run();
      await tocarRegistro(env, "service_tickets", parent.id, state.actor);
      await activity(env, state.actor, "TICKET_UPDATE_CREATED", `${state.actor.name} registrou uma atualização em ${parent.theme}.`, updateCollection[1]);
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "TICKET_UPDATE_ASSIGNED", `${state.actor.name} atribuiu a você a atualização "${fields.title}", de "${parent.theme}".`, `${updateCollection[1]}/${decodeURIComponent(updateCollection[2])}`);
      return json({ ok: true }, 201);
    }
    const updateItem = url.pathname.match(/^\/api\/tickets\/(incidents|requests)\/([^/]+)\/updates\/([^/]+)$/);
    if (updateItem && (request.method === "PUT" || request.method === "DELETE")) {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar atualizações.", 403);
      const parent = await env.DB.prepare("SELECT id, theme FROM service_tickets WHERE code = ?").bind(decodeURIComponent(updateItem[2])).first<{ id: string; theme: string }>();
      if (!parent) throw new ApiError("Registro não encontrado.", 404);
      const updId = decodeURIComponent(updateItem[3]);
      const existing = await env.DB.prepare("SELECT id FROM ticket_updates WHERE id = ? AND ticket_id = ?").bind(updId, parent.id).first<{ id: string }>();
      if (!existing) throw new ApiError("Atualização não encontrada.", 404);
      if (request.method === "DELETE") {
        await env.DB.prepare("DELETE FROM ticket_updates WHERE id = ?").bind(updId).run();
      await tocarRegistro(env, "service_tickets", parent.id, state.actor);
        await activity(env, state.actor, "TICKET_UPDATE_DELETED", `${state.actor.name} excluiu uma atualização de ${parent.theme}.`, updateItem[1]);
        return json({ ok: true });
      }
      const fields = ticketUpdateFields(await request.json() as Record<string, unknown>);
      await env.DB.prepare("UPDATE ticket_updates SET title = ?, description = ?, owner = ?, status = ?, start_date = ?, end_date = ?, notes = ?, data = ?, updated_at = ? WHERE id = ?")
        .bind(fields.title, fields.description, fields.owner, fields.status, fields.startDate, fields.endDate, fields.notes, fields.data, now(), updId).run();
      await tocarRegistro(env, "service_tickets", parent.id, state.actor);
      await activity(env, state.actor, "TICKET_UPDATE_UPDATED", `${state.actor.name} atualizou um registro de ${parent.theme}.`, updateItem[1]);
      return json({ ok: true });
    }
    const ticketNotes = url.pathname.match(/^\/api\/tickets\/(incidents|requests)\/([^/]+)\/notes$/);
    if (ticketNotes && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar registros.", 403);
      const target = await env.DB.prepare("SELECT id, theme, kind, status, critical_id, acceptance_link, acceptance_waiver, has_acceptance, observations, blockers, next_activities FROM service_tickets WHERE code = ?").bind(decodeURIComponent(ticketNotes[2])).first<{ id: string; theme: string; kind: string; status: string; critical_id: string | null; acceptance_link: string; acceptance_waiver: string; has_acceptance: string }>();
      if (!target) throw new ApiError("Registro não encontrado.", 404);
      const input = await request.json() as { observations?: unknown; blockers?: unknown };
      // Tirar o link de um incidente já concluído deixaria o registro sem prova.
      if (target.kind === "incident" && target.status === "Concluído") {
        exigirTermoDeAceite("o incidente", termoDeAceiteDe(input as Record<string, unknown>, { possui: target.has_acceptance || "", link: target.acceptance_link || "", justificativa: target.acceptance_waiver || "" }));
      }
      // Campo que nao veio no pedido fica como esta gravado.
      const veioNoChamado = (chave: string) => Object.prototype.hasOwnProperty.call(input as Record<string, unknown>, chave);
      const guardadoDoChamado = target as unknown as { observations?: string; blockers?: string; next_activities?: string };
      const observacoesChamado = veioNoChamado("observations") ? String(input.observations || "").trim() : String(guardadoDoChamado.observations || "");
      const impedimentosChamado = veioNoChamado("blockers") ? String(input.blockers || "").trim() : String(guardadoDoChamado.blockers || "");
      const proximasDoChamado = veioNoChamado("nextActivities") ? String((input as Record<string, unknown>).nextActivities || "").trim() : String(guardadoDoChamado.next_activities || "");
      await env.DB.prepare("UPDATE service_tickets SET observations = ?, blockers = ?, next_activities = ?, acceptance_link = COALESCE(?, acceptance_link), updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(observacoesChamado, impedimentosChamado, proximasDoChamado, (input.acceptanceLink === undefined ? null : linkSeguro(input.acceptanceLink)), now(), state.actor.userId, target.id).run();
      // As observações são o mesmo campo nos dois espaços: acompanham o vínculo.
      if (target.critical_id) await env.DB.prepare("UPDATE critical_topics SET observations = ?, updated_at = ?, updated_by = ? WHERE id = ?").bind(observacoesChamado, now(), state.actor.userId, target.critical_id).run();
      await activity(env, state.actor, "TICKET_UPDATED", `${state.actor.name} atualizou o acompanhamento de ${target.theme}.`, ticketNotes[1]);
      return json({ ok: true });
    }
    const ticketItem = url.pathname.match(/^\/api\/tickets\/(incidents|requests)\/([^/]+)$/);
    if (ticketItem && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar registros.", 403);
      const existing = await env.DB.prepare("SELECT id, created_at, critical_id, acceptance_link, acceptance_waiver, has_acceptance, status_report, lecom_assoc, lecom_assoc_code FROM service_tickets WHERE code = ?").bind(decodeURIComponent(ticketItem[2])).first<{ id: string; created_at: number; critical_id: string | null; acceptance_link: string; acceptance_waiver: string; has_acceptance: string; status_report: string; lecom_assoc: string; lecom_assoc_code: string }>();
      if (!existing) throw new ApiError("Registro não encontrado.", 404);
      const corpoChamado = await request.json() as Record<string, unknown>;
      const fields = ticketFields(corpoChamado, await boardStatusLabels(env, ticketItem[1]));
      await ajustarPrazoEvidencia(env, ticketItem[1], existing.id, fields.status);
      const termoChamado = termoDeAceiteDe(corpoChamado, { possui: existing.has_acceptance || "", link: existing.acceptance_link || "", justificativa: existing.acceptance_waiver || "" });
      const lecomChamado = lecomAssociadoDe(corpoChamado, { has: existing.lecom_assoc || "", code: existing.lecom_assoc_code || "" });
      if (ticketItem[1] === "incidents" && fields.status === "Concluído") exigirTermoDeAceite("o incidente", termoChamado);
      await env.DB.prepare("UPDATE service_tickets SET ticket_code = ?, theme = ?, description = ?, requester = ?, occurred_at = ?, systems = ?, priority = ?, status = ?, owner = ?, opened_at = ?, due_at = ?, concluded_at = ?, acceptance_link = ?, acceptance_waiver = ?, has_acceptance = ?, status_report = ?, lecom_assoc = ?, lecom_assoc_code = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(fields.ticketCode, fields.theme, fields.description, fields.requester, fields.occurredAt, fields.systems, fields.priority, fields.status, fields.owner, fields.openedAt, fields.dueAt, fields.concludedAt, termoChamado.link, termoChamado.justificativa, termoChamado.possui, statusReportDe(corpoChamado, existing.status_report || ""), lecomChamado.has, lecomChamado.code, fields.data, now(), state.actor.userId, existing.id).run();
      // A marcação só muda quando o formulário manda o campo. As telas que
      // salvam apenas parte dos dados — mudar o status no detalhe, arrastar no
      // kanban — não mandam, e por isso não desfazem o vínculo sem querer.
      const pedidoCritico = Object.prototype.hasOwnProperty.call(corpoChamado, "isCritical") ? marcadoComoCritico(corpoChamado.isCritical) : null;
      let vinculoCritico = existing.critical_id || null;
      if (pedidoCritico === true && !vinculoCritico) {
        vinculoCritico = await criarEspelhoCritico(env, state.actor, existing.id, ticketItem[1], fields);
        await activity(env, state.actor, "CRITICAL_CREATED", `${state.actor.name} marcou ${fields.theme} como demanda crítica.`, "critical");
      } else if (pedidoCritico === false && vinculoCritico) {
        const destino = await soltarEspelhoCritico(env, vinculoCritico);
        await env.DB.prepare("UPDATE service_tickets SET critical_id = NULL WHERE id = ?").bind(existing.id).run();
        await activity(env, state.actor, "CRITICAL_UPDATED", `${state.actor.name} tirou ${fields.theme} das demandas críticas${destino === "mantido" ? ", e o assunto seguiu como criticidade independente" : ""}.`, "critical");
        vinculoCritico = null;
      }
      if (vinculoCritico) await sincronizarEspelhoCritico(env, state.actor, vinculoCritico, fields);
      // Corrigir a data de criacao troca so o DIA e preserva hora, minuto e
      // segundo do registro. Achatar o horario jogava o card para fora da
      // ordem, que e justamente o que essa data serve para definir.
      const criadoEm = String(corpoChamado.createdAt || "").slice(0, 10);
      if (criadoEm) {
        checkDates({ createdAt: criadoEm }, ["createdAt"]);
        const atual = Number(existing.created_at) || now();
        const horaDoDia = ((atual % 86400000) + 86400000) % 86400000;
        const alvo = Date.parse(criadoEm + "T00:00:00Z") + horaDoDia;
        // Mesmo dia significa que nada mudou: nao mexe no registro.
        if (Math.floor(alvo / 86400000) !== Math.floor(atual / 86400000)) {
          await env.DB.prepare("UPDATE service_tickets SET created_at = ? WHERE id = ?").bind(alvo, existing.id).run();
        }
      }
      await activity(env, state.actor, "TICKET_UPDATED", `${state.actor.name} atualizou ${fields.theme}.`, ticketItem[1]);
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "TICKET_ASSIGNED", `${state.actor.name} atualizou "${fields.theme}", sob sua responsabilidade.`, `${ticketItem[1]}/${decodeURIComponent(ticketItem[2])}`);
      return json({ ok: true });
    }
    if (ticketItem && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem excluir registros.", 403);
      const target = await env.DB.prepare("SELECT id, theme, critical_id FROM service_tickets WHERE code = ?").bind(decodeURIComponent(ticketItem[2])).first<{ id: string; theme: string; critical_id: string | null }>();
      if (!target) throw new ApiError("Registro não encontrado.", 404);
      // O assunto espelhado some junto, a não ser que já tenha trabalho próprio.
      if (target.critical_id) await soltarEspelhoCritico(env, target.critical_id);
      await env.DB.prepare("DELETE FROM ticket_updates WHERE ticket_id = ?").bind(target.id).run();
      await apagarEvidenciaDoRegistro(env, target.id);
      await env.DB.prepare("DELETE FROM service_tickets WHERE id = ?").bind(target.id).run();
      await activity(env, state.actor, "TICKET_DELETED", `${state.actor.name} excluiu ${target.theme}.`, ticketItem[1]);
      return json({ ok: true });
    }

    /* ---------- Evidências ---------- */
    // Quais cards do espaço têm evidência. A tela usa para decidir se mostra o
    // botão de visualizar, sem precisar pedir a imagem de cada card.
    const evidenciaEspaco = url.pathname.match(/^\/api\/evidences\/(projects|tasks|incidents|requests|critical)$/);
    if (evidenciaEspaco && request.method === "GET") {
      await varrerEvidencias(env);
      const tabela = TABELA_DO_ESPACO[evidenciaEspaco[1]];
      const linhas = await env.DB.prepare(`SELECT r.code AS codigo, e.bytes AS tamanho, e.purge_after AS prazo FROM card_evidences e JOIN ${tabela} r ON r.id = e.record_id WHERE e.space = ?`).bind(evidenciaEspaco[1]).all<{ codigo: string; tamanho: number; prazo: number | null }>();
      return json({ items: (linhas.results || []).map((linha: { codigo: string; tamanho: number; prazo: number | null }) => ({ code: linha.codigo, bytes: Number(linha.tamanho || 0), purgeAfter: linha.prazo || null })) });
    }

    // A imagem em si. Vem com cache curto e sempre atrás do login.
    const evidenciaArquivo = url.pathname.match(/^\/api\/evidences\/(projects|tasks|incidents|requests|critical)\/([^/]+)\/file$/);
    if (evidenciaArquivo && request.method === "GET") {
      const alvo = await registroDoEspaco(env, evidenciaArquivo[1], decodeURIComponent(evidenciaArquivo[2]));
      const linha = await env.DB.prepare("SELECT mime, content, filename, purge_after FROM card_evidences WHERE space = ? AND record_id = ?").bind(evidenciaArquivo[1], alvo.id).first<{ mime: string; content: string; filename: string; purge_after: number | null }>();
      if (!linha || (linha.purge_after !== null && Number(linha.purge_after) <= now())) throw new ApiError("Evidência não encontrada.", 404);
      return new Response(bytesDeBase64(linha.content), { headers: {
        "content-type": linha.mime,
        "cache-control": "private, no-cache",
        "content-disposition": `inline; filename="${(linha.filename || "evidencia").replace(/[^\w.\-]/g, "_")}"`,
      } });
    }

    const evidenciaItem = url.pathname.match(/^\/api\/evidences\/(projects|tasks|incidents|requests|critical)\/([^/]+)$/);
    if (evidenciaItem && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem anexar evidências.", 403);
      const espaco = evidenciaItem[1];
      const alvo = await registroDoEspaco(env, espaco, decodeURIComponent(evidenciaItem[2]));
      const corpo = await request.json() as { mime?: unknown; content?: unknown; filename?: unknown };
      const mime = String(corpo.mime || "").trim().toLowerCase();
      if (!TIPOS_DE_IMAGEM.has(mime)) throw new ApiError("A evidência precisa ser uma imagem (PNG, JPG, WEBP ou GIF).", 400);
      const conteudo = String(corpo.content || "");
      if (!conteudo) throw new ApiError("A imagem chegou vazia. Tente anexar de novo.", 400);
      if (conteudo.length > TETO_EVIDENCIA) throw new ApiError("A imagem ficou grande demais mesmo depois de reduzida. Recorte a área que importa e tente de novo.", 400);
      if (!/^[A-Za-z0-9+/=]+$/.test(conteudo)) throw new ApiError("Não consegui ler a imagem enviada.", 400);
      const tamanho = Math.floor(conteudo.replace(/=+$/, "").length * 3 / 4);
      await env.DB.prepare("INSERT INTO card_evidences (id, space, record_id, filename, mime, bytes, content, purge_after, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(space, record_id) DO UPDATE SET filename = excluded.filename, mime = excluded.mime, bytes = excluded.bytes, content = excluded.content, purge_after = excluded.purge_after, created_at = excluded.created_at, created_by = excluded.created_by")
        .bind(id(), espaco, alvo.id, String(corpo.filename || "evidencia").slice(0, 120), mime, tamanho, conteudo, prazoDeExpurgo(alvo.status), now(), state.actor.userId).run();
      await activity(env, state.actor, "EVIDENCE_ATTACHED", `${state.actor.name} anexou uma evidência.`, espaco);
      return json({ ok: true, bytes: tamanho });
    }
    if (evidenciaItem && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem remover evidências.", 403);
      const alvo = await registroDoEspaco(env, evidenciaItem[1], decodeURIComponent(evidenciaItem[2]));
      await env.DB.prepare("DELETE FROM card_evidences WHERE space = ? AND record_id = ?").bind(evidenciaItem[1], alvo.id).run();
      await activity(env, state.actor, "EVIDENCE_REMOVED", `${state.actor.name} removeu uma evidência.`, evidenciaItem[1]);
      return json({ ok: true });
    }

    /* ---------- Regras de Negócio ----------
       Banco de conhecimento do time: o que a regra determina, em que tela ela
       vale e desde quando. Não tem status, responsável nem progresso — não é
       demanda que anda, é consulta que precisa estar certa. A data de criação
       do card é o próprio created_at, então nunca depende de alguém digitar.
       Regras e pontos de atenção entram um a um e a ordem importa. */
    if (url.pathname === "/api/business-rules" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT * FROM business_rules ORDER BY updated_at DESC").all<BusinessRuleRow>();
      return json({ items: rows.results.map(mapBusinessRule), canEdit: state.admin });
    }
    if (url.pathname === "/api/business-rules" && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar regras de negócio.", 403);
      const fields = businessRuleFields(await request.json() as Record<string, unknown>);
      const ruleId = id(); const created = now();
      const codigoRegra = `RN-${ruleId.slice(0, 8).toUpperCase()}`;
      await env.DB.prepare("INSERT INTO business_rules (id, code, theme, screen_system, context, rules, attentions, implemented_at, data, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(ruleId, codigoRegra, fields.theme, fields.system, fields.context, fields.rules, fields.attentions, fields.implementedAt, "{}", created, created, state.actor.userId, state.actor.userId).run();
      await activity(env, state.actor, "RULE_CREATED", `${state.actor.name} cadastrou a regra de negócio ${fields.theme}.`, "rules");
      return json({ ok: true, code: codigoRegra }, 201);
    }
    const regraDetalhe = url.pathname.match(/^\/api\/business-rules\/([^/]+)\/detail$/);
    if (regraDetalhe && request.method === "GET") {
      const row = await env.DB.prepare("SELECT * FROM business_rules WHERE code = ?").bind(decodeURIComponent(regraDetalhe[1])).first<BusinessRuleRow>();
      if (!row) throw new ApiError("Regra não encontrada.", 404);
      const autoresRegra = await autoresPorId(env);
      return json({ rule: { ...mapBusinessRule(row), updatedByName: nomeDoAutor(autoresRegra, row.updated_by) }, canEdit: state.admin });
    }
    const regraItem = url.pathname.match(/^\/api\/business-rules\/([^/]+)$/);
    if (regraItem && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar regras de negócio.", 403);
      const existente = await env.DB.prepare("SELECT * FROM business_rules WHERE code = ?").bind(decodeURIComponent(regraItem[1])).first<BusinessRuleRow>();
      if (!existente) throw new ApiError("Regra não encontrada.", 404);
      const fields = businessRuleFields(await request.json() as Record<string, unknown>, existente);
      await env.DB.prepare("UPDATE business_rules SET theme = ?, screen_system = ?, context = ?, rules = ?, attentions = ?, implemented_at = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(fields.theme, fields.system, fields.context, fields.rules, fields.attentions, fields.implementedAt, now(), state.actor.userId, existente.id).run();
      await activity(env, state.actor, "RULE_UPDATED", `${state.actor.name} atualizou a regra de negócio ${fields.theme}.`, "rules");
      return json({ ok: true });
    }
    if (regraItem && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem excluir regras de negócio.", 403);
      const alvo = await env.DB.prepare("SELECT id, theme FROM business_rules WHERE code = ?").bind(decodeURIComponent(regraItem[1])).first<{ id: string; theme: string }>();
      if (!alvo) throw new ApiError("Regra não encontrada.", 404);
      await env.DB.prepare("DELETE FROM business_rules WHERE id = ?").bind(alvo.id).run();
      await activity(env, state.actor, "RULE_DELETED", `${state.actor.name} excluiu a regra de negócio ${alvo.theme}.`, "rules");
      return json({ ok: true });
    }

    /* ---------- Links úteis ----------
       Todo mundo com acesso vê; cadastrar, editar e excluir é dos
       administradores, como nos outros espaços. */
    /* ---------- Consultas SQL ----------
       Biblioteca de consultas: só o perfil Proprietário vê, cadastra, edita e exclui. */
    if (url.pathname === "/api/sql-queries" || url.pathname.startsWith("/api/sql-queries/")) {
      if (!state.owner) throw new ApiError("Este espaço é exclusivo do perfil Proprietário.", 403);
      const camposConsulta = (input: Record<string, unknown>) => {
        const title = String(input.title || "").trim();
        const query = String(input.query || "").replace(/\s+$/, "");
        if (!title) throw new ApiError("Informe o título da consulta.", 400);
        if (!query.trim()) throw new ApiError("Cole a consulta SQL.", 400);
        return { title: title.slice(0, 200), description: String(input.description || "").trim().slice(0, 4000), query: query.slice(0, 100000), explanation: String(input.explanation || "").trim().slice(0, 20000) };
      };
      if (url.pathname === "/api/sql-queries" && request.method === "GET") {
        const autores = await autoresPorId(env);
        const rows = await env.DB.prepare("SELECT * FROM sql_queries ORDER BY title COLLATE NOCASE").all<{ id: string; title: string; description: string; query: string; explanation: string; created_at: number; updated_at: number; updated_by: string }>();
        return json({ items: rows.results.map(r => ({ id: r.id, title: r.title, description: r.description, query: r.query, explanation: r.explanation, createdAt: r.created_at, updatedAt: r.updated_at, updatedByName: nomeDoAutor(autores, r.updated_by) })) });
      }
      if (url.pathname === "/api/sql-queries" && request.method === "POST") {
        sameOrigin(request);
        const f = camposConsulta(await request.json() as Record<string, unknown>);
        const novoId = id(), criado = now();
        await env.DB.prepare("INSERT INTO sql_queries (id, title, description, query, explanation, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(novoId, f.title, f.description, f.query, f.explanation, criado, criado, state.actor.userId, state.actor.userId).run();
        await activity(env, state.actor, "SQL_CREATED", `${state.actor.name} cadastrou a consulta SQL ${f.title}.`, "consultas");
        return json({ ok: true, id: novoId }, 201);
      }
      const item = url.pathname.match(/^\/api\/sql-queries\/([^/]+)$/);
      if (item && request.method === "PUT") {
        sameOrigin(request);
        const alvo = await env.DB.prepare("SELECT id FROM sql_queries WHERE id = ?").bind(decodeURIComponent(item[1])).first<{ id: string }>();
        if (!alvo) throw new ApiError("Consulta não encontrada.", 404);
        const f = camposConsulta(await request.json() as Record<string, unknown>);
        await env.DB.prepare("UPDATE sql_queries SET title = ?, description = ?, query = ?, explanation = ?, updated_at = ?, updated_by = ? WHERE id = ?")
          .bind(f.title, f.description, f.query, f.explanation, now(), state.actor.userId, alvo.id).run();
        await activity(env, state.actor, "SQL_UPDATED", `${state.actor.name} atualizou a consulta SQL ${f.title}.`, "consultas");
        return json({ ok: true });
      }
      if (item && request.method === "DELETE") {
        sameOrigin(request);
        const alvo = await env.DB.prepare("SELECT id, title FROM sql_queries WHERE id = ?").bind(decodeURIComponent(item[1])).first<{ id: string; title: string }>();
        if (!alvo) throw new ApiError("Consulta não encontrada.", 404);
        await env.DB.prepare("DELETE FROM sql_queries WHERE id = ?").bind(alvo.id).run();
        await activity(env, state.actor, "SQL_DELETED", `${state.actor.name} excluiu a consulta SQL ${alvo.title}.`, "consultas");
        return json({ ok: true });
      }
      throw new ApiError("Rota não encontrada.", 404);
    }

    if (url.pathname === "/api/useful-links" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT * FROM useful_links ORDER BY title COLLATE NOCASE").all<UsefulLinkRow>();
      return json({ items: rows.results.map(mapUsefulLink), canEdit: state.admin });
    }
    if (url.pathname === "/api/useful-links" && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar links.", 403);
      const fields = usefulLinkFields(await request.json() as Record<string, unknown>);
      const linkId = id(); const created = now();
      await env.DB.prepare("INSERT INTO useful_links (id, title, url, description, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(linkId, fields.title, fields.url, fields.description, created, created, state.actor.userId, state.actor.userId).run();
      await activity(env, state.actor, "LINK_CREATED", `${state.actor.name} cadastrou o link ${fields.title}.`, "links");
      return json({ ok: true, id: linkId }, 201);
    }
    const linkItem = url.pathname.match(/^\/api\/useful-links\/([^/]+)$/);
    if (linkItem && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar links.", 403);
      const existente = await env.DB.prepare("SELECT id FROM useful_links WHERE id = ?").bind(decodeURIComponent(linkItem[1])).first<{ id: string }>();
      if (!existente) throw new ApiError("Link não encontrado.", 404);
      const fields = usefulLinkFields(await request.json() as Record<string, unknown>);
      await env.DB.prepare("UPDATE useful_links SET title = ?, url = ?, description = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(fields.title, fields.url, fields.description, now(), state.actor.userId, existente.id).run();
      await activity(env, state.actor, "LINK_UPDATED", `${state.actor.name} atualizou o link ${fields.title}.`, "links");
      return json({ ok: true });
    }
    if (linkItem && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem excluir links.", 403);
      const alvo = await env.DB.prepare("SELECT id, title FROM useful_links WHERE id = ?").bind(decodeURIComponent(linkItem[1])).first<{ id: string; title: string }>();
      if (!alvo) throw new ApiError("Link não encontrado.", 404);
      await env.DB.prepare("DELETE FROM useful_links WHERE id = ?").bind(alvo.id).run();
      await activity(env, state.actor, "LINK_DELETED", `${state.actor.name} excluiu o link ${alvo.title}.`, "links");
      return json({ ok: true });
    }

    /* ---------- Comentários dos campos livres ----------
       Observações, Impedimentos, Pontos críticos, Próximos passos, Riscos e
       Plano de execução deixaram de ser uma caixa que alguém sobrescreve: cada
       texto salvo é um comentário com autor, data e hora. Editar não apaga o
       original de vista — o comentário continua o mesmo e ganha o registro de
       quem editou e quando.

       Uma tabela e uma rota para todos os espaços: o trio (espaço, registro,
       campo) diz a que caixa o comentário pertence. */
    const ESPACOS_COM_COMENTARIO = new Set(["projects", "tasks", "critical", "incidents", "requests"]);
    const CAMPOS_COM_COMENTARIO = new Set(["observations", "blockers", "criticalPoints", "nextActivities", "risks", "executionPlan"]);

    // Quem podia escrever no campo antes pode comentar agora. A exceção é a
    // mesma de antes: o Corporativo escreve só nas observações do projeto.
    const podeComentar = (espaco: string, campo: string) =>
      state.admin || (espaco === "projects" && campo === "observations" && state.record?.role === "CORPORATE");

    const comentarioLista = url.pathname.match(/^\/api\/comentarios\/([^/]+)\/([^/]+)$/);
    if (comentarioLista && request.method === "GET") {
      const espaco = decodeURIComponent(comentarioLista[1]);
      if (!ESPACOS_COM_COMENTARIO.has(espaco)) throw new ApiError("Espaço inválido.", 400);
      const registro = decodeURIComponent(comentarioLista[2]);
      // Comentários, curtidas e nomes vão juntos, em paralelo (em fila, cada
      // consulta somava a viagem até o banco nos EUA).
      const [linhas, curtidasDoRegistro, cadastroDosNomes] = await Promise.all([
        env.DB.prepare("SELECT * FROM comentarios WHERE espaco = ? AND registro = ? ORDER BY criado_em ASC")
          .bind(espaco, registro).all<ComentarioRow>(),
        // Uma consulta só para as curtidas de todos os comentários do registro:
        // uma por comentário faria dezenas de idas ao banco numa tela só.
        env.DB.prepare("SELECT c.comentario_id, c.usuario_id, c.usuario_nome FROM comentario_curtidas c JOIN comentarios m ON m.id = c.comentario_id WHERE m.espaco = ? AND m.registro = ?")
          .bind(espaco, registro).all<CurtidaRow>(),
        env.DB.prepare("SELECT id, display_name FROM portal_users").all<{ id: string; display_name: string }>(),
      ]);
      const porComentario = new Map<string, CurtidaRow[]>();
      (curtidasDoRegistro.results || []).forEach((curtida: CurtidaRow) => {
        if (!porComentario.has(curtida.comentario_id)) porComentario.set(curtida.comentario_id, []);
        (porComentario.get(curtida.comentario_id) as CurtidaRow[]).push(curtida);
      });
      const nomesPorId = new Map<string, string>((cadastroDosNomes.results || []).map((pessoa: { id: string; display_name: string }) => [pessoa.id, pessoa.display_name]));
      return json({ items: (linhas.results || []).map((linha: ComentarioRow) => mapComentario(linha, porComentario.get(linha.id), nomesPorId)), canEdit: state.admin, meuId: state.record?.id || "" });
    }

    const comentarioNovo = url.pathname.match(/^\/api\/comentarios\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (comentarioNovo && request.method === "POST") {
      sameOrigin(request);
      const espaco = decodeURIComponent(comentarioNovo[1]);
      const campo = decodeURIComponent(comentarioNovo[3]);
      if (!ESPACOS_COM_COMENTARIO.has(espaco)) throw new ApiError("Espaço inválido.", 400);
      if (!CAMPOS_COM_COMENTARIO.has(campo)) throw new ApiError("Campo inválido.", 400);
      if (!podeComentar(espaco, campo)) throw new ApiError("Você não tem permissão para comentar aqui.", 403);
      const registro = decodeURIComponent(comentarioNovo[2]);
      const corpoComentario = await request.json() as { texto?: unknown };
      const texto = String(corpoComentario.texto || "").trim().slice(0, 20000);
      if (!texto) throw new ApiError("Escreva alguma coisa antes de salvar.", 400);
      const quando = now();
      await env.DB.prepare("INSERT INTO comentarios (id, espaco, registro, campo, texto, autor_id, autor_nome, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id(), espaco, registro, campo, texto, state.record?.id || "", state.record?.display_name || state.actor.name, quando).run();
      await activity(env, state.actor, "COMMENT_ADDED", `${state.actor.name} comentou em ${registro}.`, `${espaco}/${registro}`);
      const citados = await mencionadosNoTexto(env, texto);
      if (citados.length) await notify(env, state.actor, citados, "COMMENT_MENTION", `${state.actor.name} mencionou você num comentário de ${registro}.`, `${espaco}/${registro}`);
      return json({ ok: true }, 201);
    }

    // Curtir e descurtir e o mesmo botao: se ja existe a linha, ela sai.
    // Qualquer pessoa aprovada pode curtir — reagir nao e editar.
    const comentarioCurtida = url.pathname.match(/^\/api\/comentarios\/([^/]+)\/curtida$/);
    if (comentarioCurtida && request.method === "POST") {
      sameOrigin(request);
      const idDoComentario = decodeURIComponent(comentarioCurtida[1]);
      const existeComentario = await env.DB.prepare("SELECT id FROM comentarios WHERE id = ?").bind(idDoComentario).first<{ id: string }>();
      if (!existeComentario) throw new ApiError("Comentário não encontrado.", 404);
      const quemCurte = state.record?.id || "";
      if (!quemCurte) throw new ApiError("Seu acesso ainda não foi aprovado.", 403);
      const jaCurtiu = await env.DB.prepare("SELECT 1 AS tem FROM comentario_curtidas WHERE comentario_id = ? AND usuario_id = ?").bind(idDoComentario, quemCurte).first<{ tem: number }>();
      if (jaCurtiu) {
        await env.DB.prepare("DELETE FROM comentario_curtidas WHERE comentario_id = ? AND usuario_id = ?").bind(idDoComentario, quemCurte).run();
        return json({ ok: true, curtido: false });
      }
      await env.DB.prepare("INSERT INTO comentario_curtidas (comentario_id, usuario_id, usuario_nome, criado_em) VALUES (?, ?, ?, ?)")
        .bind(idDoComentario, quemCurte, state.record?.display_name || state.actor.name, now()).run();
      return json({ ok: true, curtido: true });
    }

    const comentarioItem = url.pathname.match(/^\/api\/comentarios\/([^/]+)$/);
    if (comentarioItem && (request.method === "PUT" || request.method === "DELETE")) {
      sameOrigin(request);
      const alvoComentario = await env.DB.prepare("SELECT * FROM comentarios WHERE id = ?").bind(decodeURIComponent(comentarioItem[1])).first<ComentarioRow>();
      if (!alvoComentario) throw new ApiError("Comentário não encontrado.", 404);
      // Cada pessoa mexe no que escreveu. A Proprietária pode mexer em qualquer
      // um, porque é quem responde pelo conteúdo da plataforma.
      const meu = Boolean(state.record && alvoComentario.autor_id && alvoComentario.autor_id === state.record.id);
      if (!meu && !state.owner) throw new ApiError("Só quem escreveu o comentário pode alterá-lo.", 403);

      if (request.method === "DELETE") {
        // Sem isto as curtidas ficariam órfãs na tabela.
        await env.DB.prepare("DELETE FROM comentario_curtidas WHERE comentario_id = ?").bind(alvoComentario.id).run();
        await env.DB.prepare("DELETE FROM comentarios WHERE id = ?").bind(alvoComentario.id).run();
        await activity(env, state.actor, "COMMENT_DELETED", `${state.actor.name} excluiu um comentário de ${alvoComentario.registro}.`, `${alvoComentario.espaco}/${alvoComentario.registro}`);
        return json({ ok: true });
      }

      const corpoEdicao = await request.json() as { texto?: unknown };
      const novoTexto = String(corpoEdicao.texto || "").trim().slice(0, 20000);
      if (!novoTexto) throw new ApiError("Escreva alguma coisa antes de salvar.", 400);
      // Salvar o mesmo texto não conta como edição: marcar "editado" sem nada
      // ter mudado só confunde quem lê depois.
      if (novoTexto === alvoComentario.texto) return json({ ok: true, semMudanca: true });
      await env.DB.prepare("UPDATE comentarios SET texto = ?, editado_em = ?, editor_id = ?, editor_nome = ? WHERE id = ?")
        .bind(novoTexto, now(), state.record?.id || "", state.record?.display_name || state.actor.name, alvoComentario.id).run();
      await activity(env, state.actor, "COMMENT_EDITED", `${state.actor.name} editou um comentário de ${alvoComentario.registro}.`, `${alvoComentario.espaco}/${alvoComentario.registro}`);
      // Quem ja estava citado antes nao e avisado de novo a cada correcao de
      // digitacao: so quem passou a ser mencionado nesta edicao.
      const antesDaEdicao = await mencionadosNoTexto(env, alvoComentario.texto);
      const agoraCitados = await mencionadosNoTexto(env, novoTexto);
      const novosCitados = agoraCitados.filter(nome => !antesDaEdicao.includes(nome));
      if (novosCitados.length) await notify(env, state.actor, novosCitados, "COMMENT_MENTION", `${state.actor.name} mencionou você num comentário de ${alvoComentario.registro}.`, `${alvoComentario.espaco}/${alvoComentario.registro}`);
      return json({ ok: true });
    }

    /* ---------- Processos ----------
       Espaço de campos livres: quem cria o processo define as colunas da
       tabela, e as respostas entram como linhas. A ordem em que colunas e
       linhas chegam é a ordem em que foram arrastadas na tela. */
    if (url.pathname === "/api/processes" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT * FROM processes ORDER BY updated_at DESC").all<ProcessRow>();
      // O Analista vê só os processos que a Proprietária designou; para os
      // demais perfis a lista continua inteira.
      const visiveis = state.analista && state.processos !== "ALL"
        ? rows.results.filter((linha: ProcessRow) => (state.processos as string[]).includes(linha.code))
        : rows.results;
      return json({ items: visiveis.map(mapProcess), canEdit: state.admin });
    }
    if (url.pathname === "/api/processes" && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar processos.", 403);
      const fields = processFields(await request.json() as Record<string, unknown>);
      const processId = id(); const created = now();
      const codigoProcesso = `PRC-${processId.slice(0, 8).toUpperCase()}`;
      await env.DB.prepare("INSERT INTO processes (id, code, name, summary, columns, rows, notes, criticals, next_steps, data, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(processId, codigoProcesso, fields.name, fields.summary, fields.columns, fields.rows, fields.notes, fields.criticals, fields.nextSteps, "{}", created, created, state.actor.userId, state.actor.userId).run();
      await activity(env, state.actor, "PROCESS_CREATED", `${state.actor.name} cadastrou o processo ${fields.name}.`, "processes");
      return json({ ok: true, code: codigoProcesso }, 201);
    }
    const processoDetalhe = url.pathname.match(/^\/api\/processes\/([^/]+)\/detail$/);
    if (processoDetalhe && request.method === "GET") {
      const row = await env.DB.prepare("SELECT * FROM processes WHERE code = ?").bind(decodeURIComponent(processoDetalhe[1])).first<ProcessRow>();
      if (!row) throw new ApiError("Processo não encontrado.", 404);
      // Sem isto, bastaria digitar o código de outro processo na barra de
      // endereços para ler um que não foi designado.
      if (state.analista && state.processos !== "ALL" && !(state.processos as string[]).includes(row.code)) throw new ApiError("Este processo não está entre os que você pode ver.", 403);
      const autoresProcesso = await autoresPorId(env);
      return json({ process: { ...mapProcess(row), updatedByName: nomeDoAutor(autoresProcesso, row.updated_by) }, canEdit: state.admin });
    }
    /* ---------- Anexos do processo ----------
       Mesma lista de links de Projetos, guardada na coluna "data", que
       existe desde a criacao da tabela mas nunca tinha uso. */
    const processAttachments = url.pathname.match(/^\/api\/processes\/([^/]+)\/attachments$/);
    if (processAttachments && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar anexos.", 403);
      const codigoProcesso = decodeURIComponent(processAttachments[1]);
      const alvoProcesso = await env.DB.prepare("SELECT id, name FROM processes WHERE code = ?").bind(codigoProcesso).first<{ id: string; name: string }>();
      if (!alvoProcesso) throw new ApiError("Processo não encontrado.", 404);
      const entradaAnexo = await request.json() as { links?: unknown };
      const brutosAnexo = Array.isArray(entradaAnexo.links) ? entradaAnexo.links : [];
      if (brutosAnexo.length > 20) throw new ApiError("Limite de 20 links por processo.", 400);
      const limposAnexo = brutosAnexo.map((item: any) => ({ title: String(item?.title || "").trim().slice(0, 120), url: linkSeguro(item?.url ?? item) })).filter(item => item.url);
      await env.DB.prepare("UPDATE processes SET data = ?, updated_at = ?, updated_by = ? WHERE id = ?").bind(JSON.stringify(limposAnexo), now(), state.actor.userId, alvoProcesso.id).run();
      await activity(env, state.actor, "PROCESS_ATTACHMENTS", `${state.actor.name} atualizou os anexos de ${alvoProcesso.name}.`, `processes/${codigoProcesso}`);
      return json({ ok: true, links: limposAnexo });
    }
    const processoItem = url.pathname.match(/^\/api\/processes\/([^/]+)$/);
    if (processoItem && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar processos.", 403);
      const existente = await env.DB.prepare("SELECT * FROM processes WHERE code = ?").bind(decodeURIComponent(processoItem[1])).first<ProcessRow>();
      if (!existente) throw new ApiError("Processo não encontrado.", 404);
      const fields = processFields(await request.json() as Record<string, unknown>, existente);
      await env.DB.prepare("UPDATE processes SET name = ?, summary = ?, columns = ?, rows = ?, notes = ?, criticals = ?, next_steps = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(fields.name, fields.summary, fields.columns, fields.rows, fields.notes, fields.criticals, fields.nextSteps, now(), state.actor.userId, existente.id).run();
      await activity(env, state.actor, "PROCESS_UPDATED", `${state.actor.name} atualizou o processo ${fields.name}.`, "processes");
      return json({ ok: true });
    }
    if (processoItem && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem excluir processos.", 403);
      const alvoProcesso = await env.DB.prepare("SELECT id, name FROM processes WHERE code = ?").bind(decodeURIComponent(processoItem[1])).first<{ id: string; name: string }>();
      if (!alvoProcesso) throw new ApiError("Processo não encontrado.", 404);
      await env.DB.prepare("DELETE FROM processes WHERE id = ?").bind(alvoProcesso.id).run();
      await activity(env, state.actor, "PROCESS_DELETED", `${state.actor.name} excluiu o processo ${alvoProcesso.name}.`, "processes");
      return json({ ok: true });
    }

    /* ---------- Criticidades ---------- */
    if (url.pathname === "/api/critical-topics" && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT t.*, (SELECT COUNT(*) FROM critical_actions a WHERE a.topic_id = t.id AND a.status <> 'Cancelado') AS act_total, (SELECT COUNT(*) FROM critical_actions a WHERE a.topic_id = t.id AND a.status = 'Concluído') AS act_done, (SELECT s.code FROM service_tickets s WHERE s.id = t.origin_ticket_id) AS origin_code, (SELECT s.ticket_code FROM service_tickets s WHERE s.id = t.origin_ticket_id) AS origin_ticket_code FROM critical_topics t ORDER BY t.updated_at DESC").all<CriticalRow>();
      return json({ items: rows.results.map(mapCritical), canEdit: state.admin });
    }
    if (url.pathname === "/api/critical-topics" && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem cadastrar assuntos críticos.", 403);
      const fields = criticalFields(await request.json() as Record<string, unknown>, await boardStatusLabels(env, "critical"));
      const topicId = id(); const created = now(); const codigoAssunto = `CRI-${topicId.slice(0, 8).toUpperCase()}`;
      await env.DB.prepare("INSERT INTO critical_topics (id, code, subject, description, triggered_at, requester, owner, areas, priority, status, observations, critical_points, data, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(topicId, codigoAssunto, fields.subject, fields.description, fields.triggeredAt, fields.requester, fields.owner, fields.areas, fields.priority, fields.status, fields.observations, fields.criticalPoints, fields.data, created, created, state.actor.userId, state.actor.userId).run();
      await activity(env, state.actor, "CRITICAL_CREATED", `${state.actor.name} abriu a criticidade ${fields.subject}.`, "critical");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "CRITICAL_ASSIGNED", `${state.actor.name} atribuiu a você a criticidade "${fields.subject}".`, "critical");
      return json({ ok: true, code: codigoAssunto }, 201);
    }
    const criticalDetail = url.pathname.match(/^\/api\/critical-topics\/([^/]+)\/detail$/);
    if (criticalDetail && request.method === "GET") {
      const row = await env.DB.prepare("SELECT t.*, (SELECT COUNT(*) FROM critical_actions a WHERE a.topic_id = t.id AND a.status <> 'Cancelado') AS act_total, (SELECT COUNT(*) FROM critical_actions a WHERE a.topic_id = t.id AND a.status = 'Concluído') AS act_done, (SELECT s.code FROM service_tickets s WHERE s.id = t.origin_ticket_id) AS origin_code, (SELECT s.ticket_code FROM service_tickets s WHERE s.id = t.origin_ticket_id) AS origin_ticket_code FROM critical_topics t WHERE t.code = ?").bind(decodeURIComponent(criticalDetail[1])).first<CriticalRow>();
      if (!row) throw new ApiError("Assunto não encontrado.", 404);
      const acoes = await env.DB.prepare("SELECT * FROM critical_actions WHERE topic_id = ? ORDER BY position, created_at").bind(row.id).all<ActionRow>();
      const autoresCritico = await autoresPorId(env);
      return json({ topic: { ...mapCritical(row), updatedByName: nomeDoAutor(autoresCritico, row.updated_by) }, actions: acoes.results.map(mapAction), canEdit: state.admin });
    }
    const actionCollection = url.pathname.match(/^\/api\/critical-topics\/([^/]+)\/actions$/);
    if (actionCollection && request.method === "POST") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem adicionar ações.", 403);
      const parent = await env.DB.prepare("SELECT id, subject FROM critical_topics WHERE code = ?").bind(decodeURIComponent(actionCollection[1])).first<{ id: string; subject: string }>();
      if (!parent) throw new ApiError("Assunto não encontrado.", 404);
      const fields = actionFields(await request.json() as Record<string, unknown>);
      const position = await env.DB.prepare("SELECT COUNT(*) AS total FROM critical_actions WHERE topic_id = ?").bind(parent.id).first<{ total: number }>();
      const stamp = now();
      await env.DB.prepare("INSERT INTO critical_actions (id, topic_id, title, priority, status, owner, start_date, due_date, data, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id(), parent.id, fields.title, fields.priority, fields.status, fields.owner, fields.startDate, fields.dueDate, fields.data, Number(position?.total || 0), stamp, stamp).run();
      await tocarRegistro(env, "critical_topics", parent.id, state.actor);
      await activity(env, state.actor, "CRITICAL_ACTION_CREATED", `${state.actor.name} adicionou uma ação em ${parent.subject}.`, "critical");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "CRITICAL_ACTION_ASSIGNED", `${state.actor.name} atribuiu a você a ação "${fields.title}", da criticidade "${parent.subject}".`, "critical");
      return json({ ok: true }, 201);
    }
    const actionItem = url.pathname.match(/^\/api\/critical-topics\/([^/]+)\/actions\/([^/]+)$/);
    if (actionItem && (request.method === "PUT" || request.method === "DELETE")) {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar ações.", 403);
      const parent = await env.DB.prepare("SELECT id, subject FROM critical_topics WHERE code = ?").bind(decodeURIComponent(actionItem[1])).first<{ id: string; subject: string }>();
      if (!parent) throw new ApiError("Assunto não encontrado.", 404);
      const actionId = decodeURIComponent(actionItem[2]);
      const existing = await env.DB.prepare("SELECT id FROM critical_actions WHERE id = ? AND topic_id = ?").bind(actionId, parent.id).first<{ id: string }>();
      if (!existing) throw new ApiError("Ação não encontrada.", 404);
      if (request.method === "DELETE") {
        await env.DB.prepare("DELETE FROM critical_actions WHERE id = ?").bind(actionId).run();
      await tocarRegistro(env, "critical_topics", parent.id, state.actor);
        await activity(env, state.actor, "CRITICAL_ACTION_DELETED", `${state.actor.name} excluiu uma ação de ${parent.subject}.`, "critical");
        return json({ ok: true });
      }
      const fields = actionFields(await request.json() as Record<string, unknown>);
      await env.DB.prepare("UPDATE critical_actions SET title = ?, priority = ?, status = ?, owner = ?, start_date = ?, due_date = ?, data = ?, updated_at = ? WHERE id = ?")
        .bind(fields.title, fields.priority, fields.status, fields.owner, fields.startDate, fields.dueDate, fields.data, now(), actionId).run();
      await tocarRegistro(env, "critical_topics", parent.id, state.actor);
      await activity(env, state.actor, "CRITICAL_ACTION_UPDATED", `${state.actor.name} atualizou uma ação de ${parent.subject}.`, "critical");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "CRITICAL_ACTION_ASSIGNED", `${state.actor.name} atribuiu a você a ação "${fields.title}", da criticidade "${parent.subject}".`, "critical");
      return json({ ok: true });
    }
    // Observações e pontos críticos são editados na tela de acompanhamento.
    const criticalNotes = url.pathname.match(/^\/api\/critical-topics\/([^/]+)\/notes$/);
    if (criticalNotes && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar assuntos críticos.", 403);
      const target = await env.DB.prepare("SELECT id, subject, origin_ticket_id FROM critical_topics WHERE code = ?").bind(decodeURIComponent(criticalNotes[1])).first<{ id: string; subject: string; origin_ticket_id: string | null }>();
      if (!target) throw new ApiError("Assunto não encontrado.", 404);
      const input = await request.json() as { observations?: unknown; criticalPoints?: unknown };
      const observacoesAssunto = String(input.observations || "").trim();
      await env.DB.prepare("UPDATE critical_topics SET observations = ?, critical_points = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(observacoesAssunto, String(input.criticalPoints || "").trim(), now(), state.actor.userId, target.id).run();
      if (target.origin_ticket_id) await env.DB.prepare("UPDATE service_tickets SET observations = ?, updated_at = ?, updated_by = ? WHERE id = ?").bind(observacoesAssunto, now(), state.actor.userId, target.origin_ticket_id).run();
      await activity(env, state.actor, "CRITICAL_UPDATED", `${state.actor.name} atualizou o acompanhamento de ${target.subject}.`, "critical");
      return json({ ok: true });
    }
    const criticalItem = url.pathname.match(/^\/api\/critical-topics\/([^/]+)$/);
    if (criticalItem && request.method === "PUT") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem editar assuntos críticos.", 403);
      const existing = await env.DB.prepare("SELECT id, origin_ticket_id FROM critical_topics WHERE code = ?").bind(decodeURIComponent(criticalItem[1])).first<{ id: string; origin_ticket_id: string | null }>();
      if (!existing) throw new ApiError("Assunto não encontrado.", 404);
      const corpoAssunto = await request.json() as Record<string, unknown>;
      const fields = criticalFields(corpoAssunto, await boardStatusLabels(env, "critical"));
      await env.DB.prepare("UPDATE critical_topics SET subject = ?, description = ?, triggered_at = ?, requester = ?, owner = ?, areas = ?, priority = ?, status = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(fields.subject, fields.description, fields.triggeredAt, fields.requester, fields.owner, fields.areas, fields.priority, fields.status, fields.data, now(), state.actor.userId, existing.id).run();
      // Veio de um chamado: o que os dois compartilham volta para lá. Campos
      // vazios não apagam o que o chamado exige preenchido.
      if (existing.origin_ticket_id) {
        const chamadoLigado = await env.DB.prepare("SELECT id, kind, status, concluded_at, acceptance_link, acceptance_waiver, has_acceptance FROM service_tickets WHERE id = ?").bind(existing.origin_ticket_id).first<{ id: string; kind: string; status: string; concluded_at: string | null; acceptance_link: string; acceptance_waiver: string; has_acceptance: string }>();
        if (chamadoLigado) {
          const quadro = chamadoLigado.kind === "incident" ? "incidents" : "requests";
          const statusNovo = await statusChamadoPara(env, quadro, fields.status, chamadoLigado.status);
          // Concluir pelo lado da criticidade não pode furar o Termo de Aceite.
          const termoLigado = termoDeAceiteDe(corpoAssunto, { possui: chamadoLigado.has_acceptance || "", link: chamadoLigado.acceptance_link || "", justificativa: chamadoLigado.acceptance_waiver || "" });
          if (quadro === "incidents" && semAcentoQuadro(statusNovo) === "concluido") exigirTermoDeAceite("o incidente ligado a este assunto", termoLigado);
          const conclusao = semAcentoQuadro(statusNovo) === "concluido" ? (chamadoLigado.concluded_at || diaDeHoje()) : null;
          await ajustarPrazoEvidencia(env, quadro, chamadoLigado.id, statusNovo);
          await env.DB.prepare("UPDATE service_tickets SET theme = ?, description = ?, requester = COALESCE(?, requester), occurred_at = COALESCE(?, occurred_at), owner = ?, status = ?, concluded_at = ?, acceptance_link = ?, acceptance_waiver = ?, has_acceptance = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ?")
            .bind(fields.subject, fields.description, fields.requester || null, fields.triggeredAt, fields.owner, statusNovo, conclusao, termoLigado.link, termoLigado.justificativa, termoLigado.possui, JSON.stringify({ owners: fields.owners }), now(), state.actor.userId, chamadoLigado.id).run();
        }
      }
      await ajustarPrazoEvidencia(env, "critical", existing.id, fields.status);
      await activity(env, state.actor, "CRITICAL_UPDATED", `${state.actor.name} atualizou a criticidade ${fields.subject}.`, "critical");
      await notify(env, state.actor, fields.owner.split(",").map(nome => nome.trim()), "CRITICAL_UPDATED_OWNER", `${state.actor.name} atualizou a criticidade "${fields.subject}", sob sua responsabilidade.`, "critical");
      return json({ ok: true });
    }
    if (criticalItem && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.admin) throw new ApiError("Apenas administradores podem excluir assuntos críticos.", 403);
      const target = await env.DB.prepare("SELECT id, subject, origin_ticket_id FROM critical_topics WHERE code = ?").bind(decodeURIComponent(criticalItem[1])).first<{ id: string; subject: string; origin_ticket_id: string | null }>();
      if (!target) throw new ApiError("Assunto não encontrado.", 404);
      // Apagar o assunto desmarca a demanda no chamado de origem; o chamado em
      // si continua no espaço dele.
      if (target.origin_ticket_id) await env.DB.prepare("UPDATE service_tickets SET critical_id = NULL WHERE id = ?").bind(target.origin_ticket_id).run();
      await env.DB.prepare("DELETE FROM critical_actions WHERE topic_id = ?").bind(target.id).run();
      await apagarEvidenciaDoRegistro(env, target.id);
      await env.DB.prepare("DELETE FROM critical_topics WHERE id = ?").bind(target.id).run();
      await activity(env, state.actor, "CRITICAL_DELETED", `${state.actor.name} excluiu a criticidade ${target.subject}.`, "critical");
      return json({ ok: true });
    }
    /* ---------- Padronização de opções (só a Proprietária) ----------
       As listas de Área e SQUAD são montadas a partir dos próprios projetos.
       Variações de grafia ("Pós Cirúrgico" e "Pós-Cirúrgico") viram opções
       diferentes, e a única correção definitiva é unificar nos projetos. */
    if (url.pathname === "/api/admin/options" && request.method === "GET") {
      if (!state.owner) throw new ApiError("Apenas a Proprietária pode padronizar as opções.", 403);
      const areas = await env.DB.prepare("SELECT area AS value, COUNT(*) AS total FROM project_records WHERE TRIM(COALESCE(area, '')) <> '' GROUP BY area ORDER BY area COLLATE NOCASE").all<{ value: string; total: number }>();
      const squads = await env.DB.prepare("SELECT json_extract(data, '$.squad') AS value, COUNT(*) AS total FROM project_records WHERE TRIM(COALESCE(json_extract(data, '$.squad'), '')) <> '' GROUP BY value ORDER BY value COLLATE NOCASE").all<{ value: string; total: number }>();
      const groupings = await env.DB.prepare("SELECT json_extract(data, '$.grouping') AS value, COUNT(*) AS total FROM project_records WHERE TRIM(COALESCE(json_extract(data, '$.grouping'), '')) <> '' GROUP BY value ORDER BY value COLLATE NOCASE").all<{ value: string; total: number }>();
      const owners = await contarResponsaveis(env);
      const extras = await env.DB.prepare("SELECT field, value FROM custom_options").all<{ field: string; value: string }>();
      return json({ area: areas.results, squad: squads.results, grouping: groupings.results, owner: owners, custom: extras.results });
    }
    if (url.pathname === "/api/admin/options" && request.method === "PUT") {
      sameOrigin(request);
      if (!state.owner) throw new ApiError("Apenas a Proprietária pode padronizar as opções.", 403);
      const input = await request.json() as { field?: string; from?: string; to?: string };
      const field = String(input.field || "");
      if (field !== "area" && field !== "squad" && field !== "grouping" && field !== "owner") throw new ApiError("Campo inválido.", 400);
      const from = String(input.from || "").trim(), to = String(input.to || "").trim();
      if (!from || !to) throw new ApiError("Informe o valor atual e o novo valor.", 400);
      if (from === to) throw new ApiError("Os valores são iguais.", 400);
      const stamp = now();
      // O agrupamento é gravado em três chaves do mesmo JSON. O tema só é
      // trocado quando repetia o agrupamento antigo — se alguém escreveu outra
      // coisa ali, aquilo era intencional e fica como está.
      if (field === "owner") {
        const total = await unificarResponsavel(env, from, to);
        await activity(env, state.actor, "OPTION_MERGED", `${state.actor.name} unificou o responsável "${from}" em "${to}" (${total} registro(s)).`, "admin/options");
        return json({ ok: true, updated: total });
      }
      const result = field === "area"
        ? await env.DB.prepare("UPDATE project_records SET area = ?, updated_at = ? WHERE area = ?").bind(to, stamp, from).run()
        : field === "squad"
        ? await env.DB.prepare("UPDATE project_records SET data = json_set(data, '$.squad', ?), updated_at = ? WHERE json_extract(data, '$.squad') = ?").bind(to, stamp, from).run()
        : await env.DB.prepare("UPDATE project_records SET data = json_set(json_set(json_set(data, '$.grouping', ?), '$.details.grouping', ?), '$.theme', CASE WHEN json_extract(data, '$.theme') = ? THEN ? ELSE json_extract(data, '$.theme') END), updated_at = ? WHERE json_extract(data, '$.grouping') = ?").bind(to, to, from, to, stamp, from).run();
      // A grafia antiga não pode continuar sendo oferecida na lista.
      await env.DB.prepare("DELETE FROM custom_options WHERE field = ? AND value = ?").bind(field, from).run();
      const alterados = Number(result.meta.changes || 0);
      await activity(env, state.actor, "OPTION_MERGED", `${state.actor.name} unificou "${from}" em "${to}" (${alterados} projeto(s)).`, "admin/options");
      return json({ ok: true, updated: alterados });
    }
    if (url.pathname === "/api/admin/options" && request.method === "DELETE") {
      sameOrigin(request);
      if (!state.owner) throw new ApiError("Apenas a Proprietária pode padronizar as opções.", 403);
      const input = await request.json() as { field?: string; value?: string };
      const field = String(input.field || ""), value = String(input.value || "").trim();
      if (field !== "area" && field !== "squad" && field !== "grouping") throw new ApiError("Campo inválido.", 400);
      if (!value) throw new ApiError("Informe a opção.", 400);
      const uso = field === "area"
        ? await env.DB.prepare("SELECT COUNT(*) AS total FROM project_records WHERE area = ?").bind(value).first<{ total: number }>()
        : field === "squad"
        ? await env.DB.prepare("SELECT COUNT(*) AS total FROM project_records WHERE json_extract(data, '$.squad') = ?").bind(value).first<{ total: number }>()
        : await env.DB.prepare("SELECT COUNT(*) AS total FROM project_records WHERE json_extract(data, '$.grouping') = ?").bind(value).first<{ total: number }>();
      if (Number(uso?.total || 0)) throw new ApiError(`Ainda há ${uso?.total} projeto(s) usando essa opção. Unifique-a em outra antes de excluir.`, 400);
      await env.DB.prepare("DELETE FROM custom_options WHERE field = ? AND value = ?").bind(field, value).run();
      await activity(env, state.actor, "OPTION_DELETED", `${state.actor.name} removeu a opção "${value}".`, "admin/options");
      return json({ ok: true });
    }
    /* ---------- Foto do usuário ----------
       Só Proprietário e Administrador têm foto: são os perfis que aparecem
       assinando registro, aprovando acesso e respondendo pelo que muda. A
       imagem chega já reduzida pelo navegador; o teto aqui é rede de segurança.
       Guardada em tabela própria, e não numa coluna de portal_users, porque a
       listagem de usuários é lida o tempo todo e não pode carregar a imagem
       de todo mundo junto. */
    const fotoDoUsuario = url.pathname.match(/^\/api\/users\/([^/]+)\/photo$/);
    if (fotoDoUsuario && request.method === "GET") {
      const alvoFoto = decodeURIComponent(fotoDoUsuario[1]);
      const linhaFoto = await env.DB.prepare("SELECT mime, content, updated_at FROM user_photos WHERE user_id = ?").bind(alvoFoto).first<{ mime: string; content: string; updated_at: number }>();
      if (!linhaFoto) throw new ApiError("Este perfil ainda não tem foto.", 404);
      return new Response(bytesDeBase64(linhaFoto.content), {
        headers: {
          "content-type": linhaFoto.mime,
          // Sem cache: trocar a foto tem que aparecer na hora, em todas as telas.
          "cache-control": "private, no-cache",
          "content-disposition": "inline",
        },
      });
    }
    if (fotoDoUsuario && (request.method === "PUT" || request.method === "DELETE")) {
      sameOrigin(request);
      const alvoFoto = decodeURIComponent(fotoDoUsuario[1]);
      // A foto e de quem e dono do perfil. Nem administrador troca a foto de
      // outra pessoa: isso e aparencia de alguem, nao dado de cadastro.
      if (!state.record || state.record.id !== alvoFoto) throw new ApiError("Cada pessoa altera a própria foto.", 403);
      const perfilFoto = await env.DB.prepare("SELECT id, display_name, role FROM portal_users WHERE id = ?").bind(alvoFoto).first<{ id: string; display_name: string; role: Role }>();
      if (!perfilFoto) throw new ApiError("Perfil não encontrado.", 404);
      if (perfilFoto.role !== "OWNER" && perfilFoto.role !== "ADMIN") throw new ApiError("A foto é só para os perfis Proprietário e Administrador.", 400);
      if (request.method === "DELETE") {
        await env.DB.prepare("DELETE FROM user_photos WHERE user_id = ?").bind(alvoFoto).run();
        await activity(env, state.actor, "USER_PHOTO_REMOVED", `${state.actor.name} removeu a foto de ${perfilFoto.display_name}.`, "admin/users");
        return json({ ok: true });
      }
      const corpoFoto = await request.json() as { mime?: unknown; content?: unknown };
      const tipoFoto = String(corpoFoto.mime || "").trim();
      const conteudoFoto = String(corpoFoto.content || "").trim();
      if (!TIPOS_DE_IMAGEM.has(tipoFoto)) throw new ApiError("A foto precisa ser uma imagem.", 400);
      if (!conteudoFoto) throw new ApiError("Não recebi a imagem.", 400);
      if (bytesDeBase64(conteudoFoto).length > TETO_DA_FOTO) throw new ApiError("A imagem ficou grande demais. Escolha outra.", 400);
      await env.DB.prepare("INSERT INTO user_photos (user_id, mime, content, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET mime = excluded.mime, content = excluded.content, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
        .bind(alvoFoto, tipoFoto, conteudoFoto, now(), state.actor.userId).run();
      await activity(env, state.actor, "USER_PHOTO_SET", `${state.actor.name} atualizou a foto de ${perfilFoto.display_name}.`, "admin/users");
      return json({ ok: true });
    }
    if (url.pathname === "/api/admin/users" && request.method === "GET") {
      if (!state.admin) throw new ApiError("Apenas administradores podem consultar usuários.", 403);
      const comFoto = await env.DB.prepare("SELECT user_id FROM user_photos").all<{ user_id: string }>();
      const temFoto = new Set((comFoto.results || []).map((linha: { user_id: string }) => linha.user_id));
      const users = await env.DB.prepare("SELECT id, email, display_name, status, role, requested_at, reviewed_at, process_access FROM portal_users ORDER BY requested_at DESC").all<{ id: string; email: string; display_name: string; status: UserStatus; role: Role; requested_at: number; reviewed_at: number | null }>();
      return json({ items: users.results.map(user => ({ id: user.id, name: user.display_name, email: user.email, status: user.status, statusLabel: publicStatus(user.status), role: user.role, roleLabel: publicRole(user.role), processAccess: (user as { process_access?: string }).process_access || "", requestedAt: user.requested_at, reviewedAt: user.reviewed_at, hasPhoto: temFoto.has(user.id) })) });
    }
    const userUpdate = url.pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (userUpdate && request.method === "PATCH") {
      sameOrigin(request);
      // Quem manda no cadastro das pessoas é o Proprietário: tipo de acesso,
      // nome, desativar e reativar. Administrador cuida do trabalho nos espaços.
      if (!state.owner) throw new ApiError("Somente o perfil Proprietário pode alterar perfis.", 403);
      const body = await request.json() as { role?: Role; action?: "DISABLE" | "ENABLE"; displayName?: string; processAccess?: unknown };
      const target = await env.DB.prepare("SELECT id, display_name, email, status, role FROM portal_users WHERE id = ?").bind(decodeURIComponent(userUpdate[1])).first<{ id: string; display_name: string; email: string; status: UserStatus; role: Role }>();
      if (!target) throw new ApiError("Usuário não encontrado.", 404);
      if (body.role && body.role !== "ADMIN" && body.role !== "USER" && body.role !== "CORPORATE" && body.role !== "OWNER" && body.role !== "PROCESS_ANALYST") throw new ApiError("Tipo de acesso inválido.", 400);
      // Quais processos esse perfil enxerga. Chega como "ALL" ou como lista de
      // códigos; qualquer outra coisa vira lista vazia, que não abre nada.
      if (Object.prototype.hasOwnProperty.call(body, "processAccess")) {
        const papelFinal = body.role || target.role;
        if (papelFinal !== "PROCESS_ANALYST") throw new ApiError("Só o perfil Analista de Processos tem processos designados.", 400);
        let guardar = "";
        if (body.processAccess === "ALL") guardar = "ALL";
        else if (Array.isArray(body.processAccess)) {
          const codigos = body.processAccess.map(String).map(item => item.trim()).filter(Boolean).slice(0, 500);
          const existentes = new Set<string>();
          if (codigos.length) {
            const marcas = codigos.map(() => "?").join(", ");
            const achados = await env.DB.prepare(`SELECT code FROM processes WHERE code IN (${marcas})`).bind(...codigos).all<{ code: string }>();
            (achados.results || []).forEach((linha: { code: string }) => existentes.add(linha.code));
          }
          guardar = JSON.stringify(codigos.filter(codigo => existentes.has(codigo)));
        }
        await env.DB.prepare("UPDATE portal_users SET process_access = ? WHERE id = ?").bind(guardar, target.id).run();
      }
      // Trocar para outro perfil apaga a designação: ela só faz sentido aqui.
      if (body.role && body.role !== "PROCESS_ANALYST") await env.DB.prepare("UPDATE portal_users SET process_access = '' WHERE id = ?").bind(target.id).run();
      if (body.role === "OWNER") {
        if (!state.owner) throw new ApiError("Apenas a Proprietária pode conceder esse nível de acesso.", 403);
        if (target.status !== "APPROVED") throw new ApiError("O perfil precisa estar ativo para virar Proprietário.", 403);
      }
      // Perder o último Proprietário trava a plataforma: sem nenhum ativo,
      // nem pela tela dá para conceder o nível de volta. Já aconteceu uma vez.
      const saindo = target.role === "OWNER" && ((body.role && body.role !== "OWNER") || body.action === "DISABLE");
      if (saindo) {
        const outros = await env.DB.prepare("SELECT COUNT(*) AS total FROM portal_users WHERE role = 'OWNER' AND status = 'APPROVED' AND id <> ?").bind(target.id).first();
        if (!Number(outros?.total || 0)) throw new ApiError("É preciso haver outro Proprietário ativo antes de retirar este.", 400);
      }
      // Só a Proprietária ajusta nomes, para padronizar o cadastro feito à mão.
      if (typeof body.displayName === "string") {
        if (!state.owner) throw new ApiError("Apenas a Proprietária pode editar nomes de perfis.", 403);
        const nome = body.displayName.trim().replace(/\s+/g, " ").slice(0, 80);
        if (nome.length < 2) throw new ApiError("Informe um nome válido.", 400);
        await env.DB.prepare("UPDATE portal_users SET display_name = ? WHERE id = ?").bind(nome, target.id).run();
        await activity(env, state.actor, "PROFILE_RENAMED", `${state.actor.name} alterou o nome de ${target.display_name} para ${nome}.`, "admin/users");
      }
      if (target.email === state.actor.email && (body.action === "DISABLE" || (body.role && body.role !== "ADMIN" && body.role !== "OWNER"))) throw new ApiError("Você não pode remover seu próprio acesso de administradora.", 400);
      if (body.role && body.role !== target.role) {
        await env.DB.prepare("UPDATE portal_users SET role = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?").bind(body.role, now(), state.actor.userId, target.id).run();
        await activity(env, state.actor, "ROLE_CHANGED", `${state.actor.name} alterou o tipo de acesso de ${target.display_name} para ${publicRole(body.role)}.`, "admin/users");
      }
      if (body.action === "DISABLE" || body.action === "ENABLE") {
        const nextStatus: UserStatus = body.action === "DISABLE" ? "DISABLED" : "APPROVED";
        await env.DB.prepare("UPDATE portal_users SET status = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?").bind(nextStatus, now(), state.actor.userId, target.id).run();
        await activity(env, state.actor, "PROFILE_STATUS", `${state.actor.name} ${body.action === "DISABLE" ? "desativou" : "reativou"} o perfil de ${target.display_name}.`, "admin/users");
      }
      return json({ ok: true });
    }
    if (userUpdate && request.method === "DELETE") {
      sameOrigin(request);
      // Excluir é mais grave do que desativar: anda junto com o resto.
      if (!state.owner) throw new ApiError("Somente o perfil Proprietário pode excluir perfis.", 403);
      const target = await env.DB.prepare("SELECT id, display_name, email, status, role FROM portal_users WHERE id = ?").bind(decodeURIComponent(userUpdate[1])).first<{ id: string; display_name: string; email: string; status: UserStatus; role: Role }>();
      if (!target) throw new ApiError("Usuário não encontrado.", 404);
      if (target.email === state.actor.email) throw new ApiError("Você não pode excluir o seu próprio perfil.", 400);
      // Impede a plataforma de ficar sem nenhum administrador ativo.
      if (target.role === "OWNER") {
        const outros = await env.DB.prepare("SELECT COUNT(*) AS total FROM portal_users WHERE role = 'OWNER' AND status = 'APPROVED' AND id <> ?").bind(target.id).first();
        if (!Number(outros?.total || 0)) throw new ApiError("Não é possível excluir o único Proprietário da plataforma.", 400);
      }
      if ((target.role === "ADMIN" || target.role === "OWNER") && target.status === "APPROVED") {
        const remaining = await env.DB.prepare("SELECT COUNT(*) AS total FROM portal_users WHERE role = 'ADMIN' AND status = 'APPROVED' AND id <> ?").bind(target.id).first<{ total: number }>();
        if (!Number(remaining?.total || 0)) throw new ApiError("Este é o último administrador ativo. Promova outra pessoa antes de excluir.", 400);
      }
      await env.DB.prepare("DELETE FROM user_photos WHERE user_id = ?").bind(target.id).run();
      await env.DB.prepare("DELETE FROM portal_users WHERE id = ?").bind(target.id).run();
      await audit(env, state.actor.userId, "PROFILE_DELETED", target.id);
      await activity(env, state.actor, "PROFILE_DELETED", `${state.actor.name} excluiu o perfil de ${target.display_name}.`, "admin/users");
      return json({ ok: true });
    }
    if (url.pathname === "/api/admin/access-logs" && request.method === "GET") {
      if (!state.admin) throw new ApiError("Apenas administradores podem consultar logs.", 403);
      const entries = await env.DB.prepare("SELECT display_name, email, outcome, occurred_at FROM access_events ORDER BY occurred_at DESC LIMIT 150").all<{ display_name: string; email: string; outcome: string; occurred_at: number }>();
      return json({ items: entries.results.map(entry => ({ name: entry.display_name, email: entry.email, outcome: entry.outcome, occurredAt: entry.occurred_at })) });
    }
    return json({ error: "Rota não encontrada." }, 404);
  } catch (error) {
    const e = error as ApiError;
    // Falha da infraestrutura, nao do que a pessoa preencheu: o D1 reinicia o
    // armazenamento de vez em quando e derruba o que estava em voo. A
    // referencia tecnica fica no log; a tela recebe uma frase util e o aviso
    // de que vale repetir.
    const recado = String((e && e.message) || "");
    if (!e.status && /caused object to be reset|Network connection lost|D1_ERROR: Internal error/i.test(recado)) {
      console.log("Base instavel:", recado);
      return json({ error: "A base de dados ficou instável por um instante. O que já estava salvo continua lá — refaça o último passo.", transitorio: true }, 503);
    }
    return json({ error: e.message || "Erro interno da plataforma." }, e.status || 500);
  }
}

// Impressão digital do arquivo servido. Amostra 1 caractere a cada 8 junto do
// tamanho total: roda em ~1 ms e muda a cada publicação, que é o que importa.
function buildId(source: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 8) { hash ^= source.charCodeAt(index); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return `${source.length.toString(36)}-${hash.toString(36)}`;
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/") || url.pathname === "/auth/logout") {
      // Tempo de resposta de cada pedido: vai no cabeçalho Server-Timing e no
      // log (wrangler tail), para medir a lentidão com número, não com palpite.
      const inicio = Date.now();
      // Gravação sempre confere o cadastro no banco (nunca a cópia guardada).
      if (request.method !== "GET" && request.method !== "HEAD") esquecerCadastros();
      const resposta = secure(await api(request, env, url));
      const duracao = Date.now() - inicio;
      resposta.headers.set("server-timing", "total;dur=" + duracao);
      const rota = url.pathname.replace(/\/[A-Z]{2,5}-[A-Z0-9-]+/g, "/:codigo").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id");
      console.log(JSON.stringify({ medida: "api", metodo: request.method, rota, ms: duracao, status: resposta.status, colo: (request as any).cf?.colo || "" }));
      return resposta;
    }
    // Identidade da versão publicada. A página fica aberta por horas na aba e
    // continuava gerando o PowerPoint com código antigo; assim ela percebe.
    if (url.pathname === "/build") {
      // Sem o binding ASSETS, busca o próprio arquivo pela URL pública.
      const buscarPlataforma = async () => {
        const alvo = new Request(new URL("/plataforma-projetos.html", request.url), { headers: request.headers });
        return env.ASSETS ? env.ASSETS.fetch(alvo) : fetch(alvo);
      };
      let atual: Response;
      try { atual = await buscarPlataforma(); }
      catch { return secure(new Response(JSON.stringify({ build: "", versao: { id: env.CF_VERSION_METADATA?.id || "", data: env.CF_VERSION_METADATA?.timestamp || "" } }), { headers: { "content-type": "application/json", "cache-control": "no-store" } })); }
      return secure(new Response(JSON.stringify({ build: buildId(await atual.text()), versao: { id: env.CF_VERSION_METADATA?.id || "", data: env.CF_VERSION_METADATA?.timestamp || "" } }), { headers: { "content-type": "application/json", "cache-control": "no-store" } }));
    }
    if (url.pathname === "/plataforma-projetos.html" || url.pathname === "/status-report-projetos.pptx") {
      try { await approved(env, request); } catch { return Response.redirect(new URL("/", request.url), 302); }
      const asset = await env.ASSETS.fetch(request);
      if (url.pathname !== "/plataforma-projetos.html") return secure(asset);
      const source = await asset.text();
      const build = buildId(source);
      const sanitized = source.replace(/const initialProjects=\[[\s\S]*?\];/, "const initialProjects=[];").replace("<head>", () => `<head><script>window.portalBuild=${JSON.stringify(build)}</script><style>#loginView{display:none!important}</style>`);
      return secure(new Response(sanitized, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }));
    }
    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, { fetchAsset: path => env.ASSETS.fetch(new Request(new URL(path, request.url))), transformImage: async (body, { width, format, quality }) => (await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality })).response() }, allowedWidths);
    }
    // Arquivos estáticos (favicon, imagens, planilhas) não são rotas do app:
    // sem isso o handler do Next devolve o HTML da aplicação no lugar do arquivo.
    if (/\.[a-z0-9]+$/i.test(url.pathname) && !url.pathname.endsWith(".html")) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return secure(asset);
    }
    // A página raiz decide se mostra o pedido de acesso, o aviso de
    // solicitações pendentes ou o app — tudo isso pode mudar a qualquer
    // instante. Sem "no-store" o navegador podia continuar mostrando uma
    // versão salva de antes de uma publicação, inclusive sem o manifest do PWA.
    const pagina = await handler.fetch(request, env, ctx);
    if (request.method === "GET" && pagina.headers.get("content-type")?.includes("text/html")) {
      const headers = new Headers(pagina.headers);
      headers.set("cache-control", "no-store");
      return secure(new Response(pagina.body, { status: pagina.status, statusText: pagina.statusText, headers }));
    }
    return secure(pagina);
  },
};
export default worker;
