/** Motor do assistente: monta o retrato dos dados e conversa com o modelo.
 *
 *  Nada sai da conta Cloudflare e nada e gravado. O retrato e remontado a
 *  cada pergunta a partir do D1, vive so durante a requisicao e some junto
 *  com ela. So entram campos de trabalho — nenhum e-mail, nenhum historico
 *  de acesso, nenhum dado de quem usa a plataforma.
 */

import { hojeNoBrasil, statusDaAtividade } from "./atividades";
export interface AiBinding { run(model: string, entrada: Record<string, unknown>): Promise<any> }

const MODELO = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
// O modelo tem janela de 24k tokens. Reservamos folga para a resposta.
const TETO_DETALHES = 14000;
const TETO_INDICE = 16000;

/* ---------- utilidades de texto ---------- */

const semAcento = (texto: string) =>
  texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const limpo = (valor: unknown, limite = 400) => {
  const texto = String(valor ?? "").replace(/\s+/g, " ").trim();
  return texto.length > limite ? texto.slice(0, limite) + "..." : texto;
};

const objeto = (bruto: unknown): any => {
  try { const saida = JSON.parse(String(bruto || "{}")); return saida && typeof saida === "object" ? saida : {}; }
  catch { return {}; }
};

// Palavras que aparecem em quase toda pergunta e nao ajudam a achar registro.
const VAZIAS = new Set(["qual", "quais", "quanto", "quantos", "quantas", "quem", "onde", "quando", "como", "porque", "por", "que", "para", "com", "sem", "dos", "das", "dele", "dela", "deles", "delas", "esta", "este", "essa", "esse", "isso", "aqui", "sobre", "status", "situacao", "projeto", "projetos", "tarefa", "tarefas", "atividade", "atividades", "incidente", "incidentes", "requisicao", "requisicoes", "chamado", "chamados", "criticidade", "criticidades", "responsavel", "responsaveis", "estao", "tem", "ter", "foi", "sao", "uma", "uns", "umas", "nos", "nas", "meu", "minha", "seu", "sua", "todos", "todas", "agora", "hoje", "ainda", "mais", "menos", "muito", "pode", "preciso", "quero", "saber", "diga", "fale", "liste", "mostre", "informe", "detalhe", "resumo", "favor", "esse", "nossa", "nosso"]);

const termosDaPergunta = (pergunta: string) =>
  [...new Set(semAcento(pergunta).replace(/[^a-z0-9\s.-]/g, " ").split(/\s+/))]
    .filter(termo => termo.length >= 3 && !VAZIAS.has(termo));

/* ---------- registros ---------- */

type Registro = {
  tipo: string;
  chave: string;
  titulo: string;
  linha: string;    // uma linha no indice geral
  detalhe: string;  // bloco completo, entra so quando e relevante
  busca: string;    // texto normalizado usado para pontuar
  aberto: boolean;
  status: string;
  area: string;
  responsaveis: string[];
  priorizacoes: string[];   // "2026 T3", para filtrar sem reprocessar
  jornada: string;          // nome da jornada a que pertence, se pertencer
};

const campos = (pares: [string, unknown][]) =>
  pares.filter(([, valor]) => {
    const texto = String(valor ?? "").trim();
    return texto && texto !== "-" && texto !== "[]" && texto !== "{}" && texto !== "null";
  }).map(([rotulo, valor]) => `  ${rotulo}: ${limpo(valor)}`).join("\n");

/* ---------- contagens deterministicas ----------
   O modelo erra ao contar dezenas de linhas. Entao a conta vai pronta e ele
   so precisa ler o numero. */

function contar(linhas: any[], campo: string, rotuloVazio = "nao informado") {
  const mapa = new Map<string, number>();
  for (const linha of linhas) {
    const bruto = String(linha?.[campo] ?? "").trim() || rotuloVazio;
    // Responsavel pode vir com varias pessoas separadas por virgula.
    const partes = campo === "owner" ? bruto.split(",").map(parte => parte.trim()).filter(Boolean) : [bruto];
    for (const parte of (partes.length ? partes : [rotuloVazio])) mapa.set(parte, (mapa.get(parte) || 0) + 1);
  }
  return [...mapa.entries()].sort((a, b) => b[1] - a[1]);
}

const emLinha = (pares: [string, number][], limite = 14) =>
  pares.slice(0, limite).map(([rotulo, total]) => `${rotulo}=${total}`).join(", ") || "nenhum";

// Ninguem pergunta "quantos estao em Backlog + Em fila de dev + Em teste QA".
// Pergunta "quantos estao em aberto". Como nenhum espaco tem um status com
// esse nome, a conta vem pronta: aberto = nao concluido e nao cancelado.
const hojeISO = () => new Date().toISOString().slice(0, 10);
const FECHADOS = new Set(["concluido", "concluidos", "cancelado", "cancelados", "encerrado", "encerrados"]);
const estaAberto = (linha: any) => !FECHADOS.has(semAcento(String(linha?.status || "")).trim());
const abertos = (linhas: any[]) => (linhas || []).filter(estaAberto);

// Responsável vem como texto livre, às vezes com mais de uma pessoa.
const pessoas = (bruto: unknown) => String(bruto || "").split(/[,;/]| e /).map(parte => parte.trim()).filter(Boolean);

// Priorização: formato novo (lista de ano+trimestre+etapa) e o antigo (um ano
// solto com uma lista de trimestres). Vira sempre "2026 T3".
function priorizacoesDoProjeto(extra: any) {
  const lista = Array.isArray(extra?.priorizacoes) ? extra.priorizacoes.map((item: any) => ({
    ano: String(item?.ano || "").trim(),
    trimestre: String(item?.trimestre || "").trim().toUpperCase(),
    etapa: String(item?.etapa || "").trim(),
    etapaOutra: String(item?.etapaOutra || "").trim(),
  })) : (Array.isArray(extra?.quarters) ? extra.quarters : (Array.isArray(extra?.details?.quarters) ? extra.details.quarters : []))
    .filter(Boolean)
    .map((trimestre: any) => ({ ano: String(extra?.prioritizationYear || extra?.details?.prioritizationYear || "").trim(), trimestre: String(trimestre).toUpperCase(), etapa: "", etapaOutra: "" }));
  return lista.filter((item: any) => item.trimestre || item.ano);
}
const rotuloPriorizacao = (item: any) =>
  [item.ano, item.trimestre].filter(Boolean).join(" ") + (item.etapa ? " (" + (item.etapa === "Outra" ? (item.etapaOutra || "Outra") : item.etapa) + ")" : "");

// Quantos projetos em cada "ano trimestre", e em cada etapa priorizada.
function contarTrimestres(projetos: any[]) {
  const mapa = new Map<string, number>();
  for (const projeto of projetos) {
    for (const item of priorizacoesDoProjeto(objeto(projeto.data))) {
      const chave = [item.ano, item.trimestre].filter(Boolean).join(" ");
      if (chave) mapa.set(chave, (mapa.get(chave) || 0) + 1);
    }
  }
  return [...mapa.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}
function contarEtapas(projetos: any[]) {
  const mapa = new Map<string, number>();
  for (const projeto of projetos) {
    for (const item of priorizacoesDoProjeto(objeto(projeto.data))) {
      const etapa = item.etapa === "Outra" ? (item.etapaOutra || "Outra") : item.etapa;
      if (etapa) mapa.set(etapa, (mapa.get(etapa) || 0) + 1);
    }
  }
  return [...mapa.entries()].sort((a, b) => b[1] - a[1]);
}

/* ---------- como cada registro é chamado ----------
   O código interno (PRJ-…) não é usado por ninguém da equipe: o projeto é
   conhecido pelo número do LECOM e, enquanto esse número não existe, pelo
   título. O código continua no texto de busca, para quem digitar um. */
const numeroLecom = (projeto: any, extra: any) => String(projeto?.lecom || extra?.lecom || "").replace(/\s+/g, " ").trim();
const chaveProjeto = (projeto: any, extra: any) => {
  const numero = numeroLecom(projeto, extra);
  return numero ? `LECOM ${numero}` : limpo(projeto?.name, 90);
};

// Comparação por prefixo resolve gênero e plural: quem pergunta pela jornada
// "pós-cirúrgica" está falando da "Jornada Pós-Cirúrgico".
const PALAVRAS_DE_JORNADA = new Set(["jornada", "jornadas", "projeto", "projetos", "lecom", "lecoms", "para", "com"]);
const tocosDoNome = (nome: string) =>
  semAcento(String(nome || "")).replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter(toco => toco.length >= 4 && !PALAVRAS_DE_JORNADA.has(toco));
const prefixoComum = (a: string, b: string) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i += 1; return i; };

/* ---------- progresso ----------
   Mesma conta da tela: projeto concluído vale 100%; nos demais, o progresso é
   a parte das atividades já concluídas. O campo "progress" gravado no cadastro
   não é mantido e quase sempre é 0, por isso não serve. */
function progressoDoProjeto(status: string, feitas: number, total: number) {
  const fechado = status === "Concluídos";
  const percentual = fechado ? 100 : (total ? Math.round(feitas * 100 / total) : 0);
  const base = total ? `${feitas} de ${total} atividade(s) concluída(s)` : "nenhuma atividade cadastrada";
  return `${percentual}% (${fechado && total && feitas < total ? "fechado pelo status Concluídos; " : ""}${base})`;
}

/* ---------- montagem do retrato ---------- */

export async function montarRetrato(db: D1Database) {
  const [projetos, atividades, tarefas, subtarefas, criticos, chamados, atualizacoes, statusQuadros, marcosBrutos] = await Promise.all([
    db.prepare("SELECT id, code, name, area, status, type, lecom, owner, description, data, attachments, kind, journey_id FROM project_records ORDER BY updated_at DESC").all<any>(),
    db.prepare("SELECT project_id, milestone_id, title, owner, status, priority, due_date, planned_start, planned_end, actual_start, actual_end, blockers FROM project_tasks ORDER BY position").all<any>(),
    db.prepare("SELECT t.id, t.code, t.title, t.description, t.owner, t.priority, t.status, t.planned_start, t.planned_end, t.actual_start, t.actual_end, t.deliveries, t.observations, t.risks, t.blockers, t.project_id, t.milestone_id, t.journey_id, t.journey_milestone, p.name AS project_name, p.code AS project_code, p.lecom AS project_lecom FROM team_tasks t LEFT JOIN project_records p ON p.id = t.project_id ORDER BY t.updated_at DESC").all<any>(),
    db.prepare("SELECT task_id, title, status, owner, priority, planned_end, actual_end FROM team_subtasks ORDER BY position").all<any>(),
    db.prepare("SELECT code, subject, description, triggered_at, requester, areas, priority, status, owner, observations, critical_points FROM critical_topics ORDER BY updated_at DESC").all<any>(),
    db.prepare("SELECT id, kind, code, ticket_code, theme, requester, occurred_at, systems, priority, status, owner, opened_at, due_at, concluded_at, description, observations, blockers, next_activities FROM service_tickets ORDER BY updated_at DESC").all<any>(),
    db.prepare("SELECT ticket_id, title, description, owner, status, start_date, end_date, notes FROM ticket_updates ORDER BY position").all<any>(),
    db.prepare("SELECT board, label FROM board_statuses ORDER BY board, position").all<any>(),
    db.prepare("SELECT id, project_id, name, position, status FROM project_milestones ORDER BY position").all<any>(),
  ]);

  const agrupar = (linhas: any[], chave: string) => {
    const mapa = new Map<string, any[]>();
    for (const linha of linhas || []) {
      const valor = String(linha[chave] || "");
      if (!mapa.has(valor)) mapa.set(valor, []);
      mapa.get(valor)!.push(linha);
    }
    return mapa;
  };
  // Atividade de projeto com o status já calculado ("Em atraso" automático), igual à tela.
  const hojeBr = hojeNoBrasil();
  atividades.results = (atividades.results || []).map((item: any) => ({ ...item, status: statusDaAtividade(item, hojeBr) }));
  const porProjeto = agrupar(atividades.results, "project_id");
  const porTarefa = agrupar(subtarefas.results, "task_id");
  const porChamado = agrupar(atualizacoes.results, "ticket_id");
  const marcosPorProjeto = agrupar(marcosBrutos.results, "project_id");
  // Tarefa da equipe presa a um marco aparece no projeto como atividade.
  const tarefasDeMarco = agrupar((tarefas.results || []).filter((t: any) => t.project_id && t.milestone_id), "project_id");

  // Jornada agrupa vários LECOMs. Ela mora na mesma tabela dos projetos, com
  // kind = 'journey', e cada projeto dela aponta de volta pelo journey_id.
  const todosOsRegistros = projetos.results || [];
  const jornadas = todosOsRegistros.filter((linha: any) => linha.kind === "journey");
  const nomeDaJornada = new Map<string, string>(jornadas.map((linha: any) => [linha.id, String(linha.name || "")]));
  const membrosDaJornada = agrupar(todosOsRegistros.filter((linha: any) => linha.kind !== "journey" && linha.journey_id), "journey_id");

  const registros: Registro[] = [];

  /* Projetos */
  for (const projeto of projetos.results || []) {
    const extra = objeto(projeto.data);
    const ehJornada = projeto.kind === "journey";
    const membros = membrosDaJornada.get(projeto.id) || [];
    const chave = chaveProjeto(projeto, extra);
    const jornadaDoProjeto = nomeDaJornada.get(String(projeto.journey_id || "")) || "";
    const linhaDoMembro = (item: any) => `    · ${chaveProjeto(item, objeto(item.data))} | ${limpo(item.name, 120)} | status: ${item.status} | responsável: ${item.owner || "não atribuído"}`;
    const abertura = extra.openedDate || extra?.dates?.opened || "";
    const conclusao = extra.conclusionDate || extra?.dates?.conclusion || "";
    const entregas = Array.isArray(extra.deliveries)
      ? extra.deliveries.map((entrega: any) => `${entrega?.done ? "[feito]" : "[pendente]"} ${limpo(entrega?.description, 160)}`).join(" | ")
      : "";
    const anexos = (() => { const lista = objeto(projeto.attachments); return Array.isArray(lista) ? lista.length : 0; })();
    // "Onde o projeto está parado?" se responde pelas atividades, e elas
    // moram dentro dos marcos — inclusive tarefas da equipe penduradas num
    // marco. Vão agrupadas por marco, com o resumo por status já somado.
    const lista = [...(porProjeto.get(projeto.id) || []), ...(tarefasDeMarco.get(projeto.id) || [])];
    const feitas = lista.filter((item: any) => item.status === "Concluído").length;
    const porStatus = contar(lista, "status");
    const estaAtrasada = (item: any) => {
      const prazo = String(item.planned_end || item.due_date || "").slice(0, 10);
      return item.status === "Em atraso" || Boolean(prazo && prazo < hojeISO() && estaAberto(item));
    };
    const emAtraso = lista.filter(estaAtrasada);
    const marcos = marcosPorProjeto.get(projeto.id) || [];
    const semMarco = lista.filter((item: any) => !item.milestone_id || !marcos.some((marco: any) => marco.id === item.milestone_id));
    const blocosDeMarco = [
      ...marcos.map((marco: any) => ({ nome: marco.name, status: marco.status, itens: lista.filter((item: any) => item.milestone_id === marco.id) })),
      ...(semMarco.length ? [{ nome: "Sem marco definido", status: "", itens: semMarco }] : []),
    ].filter(bloco => bloco.itens.length);

    const linhaAtividade = (item: any) => {
      const prazo = String(item.planned_end || item.due_date || "").slice(0, 10);
      const atrasada = estaAtrasada(item);
      return `    · ${limpo(item.title, 160)} | status: ${item.status} | responsável: ${item.owner || "não atribuído"} | previsto de ${item.planned_start || "-"} a ${prazo || "-"} | início real: ${item.actual_start || "-"} | fim real: ${item.actual_end || "-"}${atrasada ? " | ATRASADA" : ""}${item.blockers ? ` | impedimento: ${limpo(item.blockers, 160)}` : ""}`;
    };

    const detalhe = [
      ehJornada ? `### JORNADA — ${projeto.name}` : `### PROJETO ${chave} — ${projeto.name}`,
      campos([
        ["Status", projeto.status],
        ["Área", projeto.area],
        ["Tipo", projeto.type],
        ["Nº LECOM", numeroLecom(projeto, extra)],
        ["Jornada a que pertence", jornadaDoProjeto],
        ["Projetos associados a esta jornada", ehJornada ? String(membros.length) : ""],
        ["Responsável", projeto.owner],
        ["Progresso", progressoDoProjeto(String(projeto.status || "").trim(), feitas, lista.length)],
        ["Data de abertura", abertura],
        ["Data de conclusão", conclusao],
        ["Aberto por", extra.openedBy],
        ["Agrupamento/Tema", extra.grouping || extra.theme],
        ["Tipo de demanda", extra.demandType],
        ["Status do workflow LECOM", extra.workflowStatus],
        ["Solicitante", extra.requester || extra.reporter],
        ["Vice-presidência", extra.vicePresident],
        ["Diretoria", extra.directorate],
        ["Líder técnico", extra.leader],
        ["Squad", extra.squad],
        ["Sistemas", extra.systems],
        ["Priorizado", extra.prioritized],
        ["Trimestres priorizados", priorizacoesDoProjeto(extra).map(rotuloPriorizacao).join(" | ")],
        ["Ordem de prioridade", extra.priorityOrder],
        ["Transferido", extra.transferred],
        ["SAC", extra.sac],
        ["Objetivo", extra.objective || projeto.description],
        ["Justificativa", extra.justification],
        ["Defesa", extra.defense],
        ["Tem impacto", extra.hasImpact],
        ["Tipo de impacto", extra.impactType],
        ["Descrição do impacto", extra.impactDescription],
        ["Entregas", entregas],
        ["Anexos", anexos ? `${anexos} link(s)` : ""],
        ["Marcos", marcos.length ? marcos.map((marco: any) => marco.name).join(" > ") : ""],
        ["Atividades", lista.length ? `${lista.length} no total, ${feitas} concluída(s), ${emAtraso.length} atrasada(s) — por status: ${emLinha(porStatus)}` : "nenhuma cadastrada"],
      ]),
      ...(ehJornada ? [`  PROJETOS DESTA JORNADA (${membros.length}) — lista completa, use todas as linhas:`, ...(membros.length ? membros.map(linhaDoMembro) : ["    (nenhum projeto associado ainda)"])] : []),
      ...(blocosDeMarco.length ? ["  ATIVIDADES POR MARCO:"] : []),
      ...blocosDeMarco.flatMap(bloco => [
        `  MARCO: ${bloco.nome}${bloco.status ? ` (marco ${bloco.status})` : ""} — ${bloco.itens.length} atividade(s): ${emLinha(contar(bloco.itens, "status"))}`,
        ...bloco.itens.slice(0, 30).map(linhaAtividade),
      ]),
    ].filter(Boolean).join("\n");

    registros.push({
      tipo: ehJornada ? "Jornada" : "Projeto",
      aberto: estaAberto(projeto),
      status: projeto.status,
      area: projeto.area || "",
      responsaveis: pessoas(projeto.owner),
      priorizacoes: priorizacoesDoProjeto(extra).map((item: any) => item.ano + "|" + item.trimestre),
      jornada: jornadaDoProjeto,
      chave,
      titulo: projeto.name,
      linha: ehJornada
        ? `- ${projeto.name} | jornada com ${membros.length} projeto(s) associado(s) | status: ${projeto.status} | responsável: ${projeto.owner || "não atribuído"}`
        : `- ${chave} | ${projeto.name} | área: ${projeto.area} | status: ${projeto.status} | responsável: ${projeto.owner || "não atribuído"}${jornadaDoProjeto ? ` | jornada: ${jornadaDoProjeto}` : ""} | abertura: ${abertura || "-"} | conclusão: ${conclusao || "-"} | priorizado: ${priorizacoesDoProjeto(extra).map(rotuloPriorizacao).join(", ") || "não"}`,
      detalhe,
      busca: semAcento([priorizacoesDoProjeto(extra).map(rotuloPriorizacao).join(" "), jornadaDoProjeto, membros.map((item: any) => item.name).join(" "), projeto.code, projeto.name, projeto.area, projeto.status, projeto.owner, projeto.lecom, extra.lecom, extra.grouping, extra.theme, extra.systems, extra.leader, extra.squad, extra.requester, extra.objective, projeto.description, lista.map((item: any) => item.title).join(" "), marcos.map((marco: any) => marco.name).join(" ")].filter(Boolean).join(" ")),
    });
  }

  /* Tarefas da equipe */
  for (const tarefa of tarefas.results || []) {
    const filhas = porTarefa.get(tarefa.id) || [];
    const detalhe = [
      `### TAREFA DA EQUIPE — ${tarefa.title}`,
      campos([
        ["Código", tarefa.code],
        ["Status", tarefa.status],
        ["Responsável", tarefa.owner],
        ["Prioridade", tarefa.priority],
        ["Projeto vinculado", tarefa.project_name ? `${tarefa.project_name} (${tarefa.project_code})` : ""],
        ["Início previsto", tarefa.planned_start],
        ["Início real", tarefa.actual_start],
        ["Fim previsto", tarefa.planned_end],
        ["Fim real", tarefa.actual_end],
        ["Descrição", tarefa.description],
        ["Entregas", tarefa.deliveries],
        ["Observações", tarefa.observations],
        ["Riscos", tarefa.risks],
        ["Impedimentos", tarefa.blockers],
      ]),
      ...filhas.map((sub: any) => `  · subtarefa: ${limpo(sub.title, 160)} | status: ${sub.status} | responsável: ${sub.owner || "não atribuído"} | fim previsto: ${sub.planned_end || "-"}`),
    ].filter(Boolean).join("\n");

    registros.push({
      tipo: "Tarefa",
      aberto: estaAberto(tarefa),
      status: tarefa.status,
      area: "",
      responsaveis: pessoas(tarefa.owner),
      priorizacoes: [],
      jornada: nomeDaJornada.get(String(tarefa.journey_id || "")) || "",
      chave: tarefa.code || tarefa.title,
      titulo: tarefa.title,
      linha: `- ${tarefa.title} | status: ${tarefa.status} | responsável: ${tarefa.owner || "não atribuído"} | prioridade: ${tarefa.priority || "-"} | projeto: ${tarefa.project_name || "-"} | fim previsto: ${tarefa.planned_end || "-"}`,
      detalhe,
      busca: semAcento([tarefa.code, tarefa.title, tarefa.status, tarefa.owner, tarefa.priority, tarefa.project_name, tarefa.description, tarefa.observations, tarefa.blockers, filhas.map((sub: any) => sub.title).join(" ")].filter(Boolean).join(" ")),
    });
  }

  /* Criticidades */
  for (const critico of criticos.results || []) {
    registros.push({
      tipo: "Criticidade",
      aberto: estaAberto(critico),
      status: critico.status,
      area: critico.areas || "",
      responsaveis: pessoas(critico.owner),
      priorizacoes: [],
      jornada: "",
      chave: critico.subject,
      titulo: critico.subject,
      linha: `- ${critico.code} | ${critico.subject} | status: ${critico.status} | prioridade: ${critico.priority} | responsável: ${critico.owner || "não atribuído"} | áreas: ${critico.areas || "-"}`,
      detalhe: [
        `### CRITICIDADE ${critico.code} — ${critico.subject}`,
        campos([
          ["Status", critico.status],
          ["Prioridade", critico.priority],
          ["Responsável", critico.owner],
          ["Solicitante", critico.requester],
          ["Áreas envolvidas", critico.areas],
          ["Disparada em", critico.triggered_at],
          ["Descrição", critico.description],
          ["Pontos críticos", critico.critical_points],
          ["Observações", critico.observations],
        ]),
      ].join("\n"),
      busca: semAcento([critico.code, critico.subject, critico.status, critico.priority, critico.owner, critico.requester, critico.areas, critico.description, critico.critical_points, critico.observations].filter(Boolean).join(" ")),
    });
  }

  /* Incidentes e requisicoes */
  for (const chamado of chamados.results || []) {
    const rotulo = chamado.kind === "incident" ? "Incidente" : "Requisição";
    const historico = porChamado.get(chamado.id) || [];
    registros.push({
      tipo: rotulo,
      aberto: estaAberto(chamado),
      status: chamado.status,
      area: "",
      responsaveis: pessoas(chamado.owner),
      priorizacoes: [],
      jornada: "",
      chave: chamado.ticket_code || chamado.code,
      titulo: chamado.theme,
      linha: `- ${rotulo} ${chamado.ticket_code || chamado.code} | ${chamado.theme} | status: ${chamado.status} | responsável TI: ${chamado.owner || "não atribuído"} | abertura: ${chamado.opened_at || "-"} | conclusão: ${chamado.concluded_at || "-"}`,
      detalhe: [
        `### ${rotulo.toUpperCase()} ${chamado.ticket_code || chamado.code} — ${chamado.theme}`,
        campos([
          ["Status", chamado.status],
          ["Responsável TI", chamado.owner],
          ["Solicitante", chamado.requester],
          ["Prioridade", chamado.priority],
          ["Sistemas", chamado.systems],
          ["Ocorrido em", chamado.occurred_at],
          ["Data de abertura", chamado.opened_at],
          ["Prazo", chamado.due_at],
          ["Data de conclusão", chamado.concluded_at],
          ["Descrição", chamado.description],
          ["Observações e impedimentos", chamado.observations],
          ["Impedimentos", chamado.blockers],
          ["Próximas atividades", chamado.next_activities],
          ["Atualizações", historico.length ? `${historico.length} registrada(s)` : ""],
        ]),
        ...historico.map((item: any) => `  · atualização: ${limpo(item.title, 160)} | status: ${item.status} | responsável: ${item.owner || "não atribuído"} | de ${item.start_date || "-"} até ${item.end_date || "-"}${item.description ? ` | ${limpo(item.description, 200)}` : ""}`),
      ].filter(Boolean).join("\n"),
      busca: semAcento([rotulo, chamado.ticket_code, chamado.code, chamado.theme, chamado.status, chamado.owner, chamado.requester, chamado.systems, chamado.description, chamado.observations, chamado.next_activities, historico.map((item: any) => item.title).join(" ")].filter(Boolean).join(" ")),
    });
  }

  /* Resumos calculados aqui, nao pelo modelo */
  // A jornada mora na mesma tabela, mas é um agrupador: contá-la como projeto
  // inflava todos os totais.
  const listaProjetos = todosOsRegistros.filter((linha: any) => linha.kind !== "journey");
  const listaChamados = chamados.results || [];
  const incidentes = listaChamados.filter((item: any) => item.kind === "incident");
  const requisicoes = listaChamados.filter((item: any) => item.kind !== "incident");
  const quadros = new Map<string, string[]>();
  for (const linha of statusQuadros.results || []) {
    if (!quadros.has(linha.board)) quadros.set(linha.board, []);
    quadros.get(linha.board)!.push(linha.label);
  }

  const listaTarefas = tarefas.results || [];
  const listaCriticos = criticos.results || [];
  const listaAtividades = atividades.results || [];

  // "O que está atrasado?" é pergunta de toda semana, e o modelo erra ao
  // comparar dezenas de datas. Comparação de texto ISO já ordena certo.
  const hoje = hojeISO();
  const nomeProjeto = new Map<string, string>();
  for (const projeto of listaProjetos) nomeProjeto.set(projeto.id, `${projeto.name} (${chaveProjeto(projeto, objeto(projeto.data))})`);
  const atrasados: string[] = [];
  for (const item of listaAtividades) {
    const prazo = String(item.planned_end || item.due_date || "").slice(0, 10);
    if (prazo && prazo < hoje && estaAberto(item)) atrasados.push(`atividade "${limpo(item.title, 110)}" do projeto ${nomeProjeto.get(item.project_id) || "-"} | prazo ${prazo} | status ${item.status} | responsável ${item.owner || "não atribuído"}`);
  }
  for (const item of listaTarefas) {
    const prazo = String(item.planned_end || "").slice(0, 10);
    if (prazo && prazo < hoje && estaAberto(item)) atrasados.push(`tarefa "${limpo(item.title, 110)}" | prazo ${prazo} | status ${item.status} | responsável ${item.owner || "não atribuído"}`);
  }
  for (const item of listaChamados) {
    const prazo = String(item.due_at || "").slice(0, 10);
    if (prazo && prazo < hoje && estaAberto(item)) atrasados.push(`${item.kind === "incident" ? "incidente" : "requisição"} ${item.ticket_code || item.code} "${limpo(item.theme, 110)}" | prazo ${prazo} | status ${item.status} | responsável TI ${item.owner || "não atribuído"}`);
  }
  atrasados.sort();

  const resumos = [
    "## RESUMOS JA CALCULADOS (use estes numeros; nao recontar)",
    `Projetos cadastrados: ${listaProjetos.length} — em aberto: ${abertos(listaProjetos).length}`,
    `  por status: ${emLinha(contar(listaProjetos, "status"))}`,
    `  por área: ${emLinha(contar(listaProjetos, "area"))}`,
    `  por responsável: ${emLinha(contar(listaProjetos, "owner"), 20)}`,
    `Jornadas cadastradas: ${jornadas.length}`,
    ...jornadas.map((jornada: any) => `  jornada "${jornada.name}": ${(membrosDaJornada.get(jornada.id) || []).length} projeto(s) associado(s)`),
    `Tarefas da equipe: ${listaTarefas.length} — em aberto: ${abertos(listaTarefas).length}`,
    `  por status: ${emLinha(contar(listaTarefas, "status"))}`,
    `  por responsável: ${emLinha(contar(listaTarefas, "owner"), 20)}`,
    `Criticidades: ${listaCriticos.length} — em aberto: ${abertos(listaCriticos).length}`,
    `  por status: ${emLinha(contar(listaCriticos, "status"))}`,
    `Incidentes: ${incidentes.length} — em aberto: ${abertos(incidentes).length}`,
    `  por status: ${emLinha(contar(incidentes, "status"))}`,
    `  por responsável TI: ${emLinha(contar(incidentes, "owner"), 20)}`,
    `  em aberto por responsável TI: ${emLinha(contar(abertos(incidentes), "owner"), 20)}`,
    `Requisições: ${requisicoes.length} — em aberto: ${abertos(requisicoes).length}`,
    `  por status: ${emLinha(contar(requisicoes, "status"))}`,
    `  por responsável TI: ${emLinha(contar(requisicoes, "owner"), 20)}`,
    `Projetos priorizados: ${listaProjetos.filter(p => priorizacoesDoProjeto(objeto(p.data)).length).length}`,
    `  por trimestre: ${emLinha(contarTrimestres(listaProjetos), 24)}`,
    `  por etapa priorizada: ${emLinha(contarEtapas(listaProjetos), 12)}`,
    `Atividades dentro de projetos: ${listaAtividades.length} — em aberto: ${abertos(listaAtividades).length}`,
    `  por status: ${emLinha(contar(listaAtividades, "status"))}`,
    "",
    `## EM ATRASO (prazo previsto anterior a ${hoje} e ainda nao concluido): ${atrasados.length}`,
    ...(atrasados.length ? atrasados.slice(0, 30).map(item => `- ${item}`) : ["nenhum"]),
    "",
    "## STATUS VALIDOS EM CADA ESPACO",
    "Projetos: Backlog de Ideação, Pendente, Em Especificação, Em Desenvolvimento, Em teste QA, Em piloto, Em operação assistida, Em Stand by, Em Retomada, Concluídos, Cancelados",
    ...[...quadros.entries()].map(([quadro, rotulos]) => {
      const nome = ({ tasks: "Tarefas", critical: "Criticidades", incidents: "Incidentes", requests: "Requisições" } as Record<string, string>)[quadro] || quadro;
      return `${nome}: ${rotulos.join(", ")}`;
    }),
  ].join("\n");

  return { registros, resumos };
}

/* ---------- filtro feito no codigo, nao pelo modelo ----------
   Pedir para o modelo varrer 56 linhas e separar "as da Ingrid" deu errado:
   ele devolveu 44 de 16. Entao quando a pergunta traz um criterio objetivo
   (pessoa, status, area, espaco, em aberto) o filtro roda aqui e o modelo
   recebe a lista pronta, so para escrever a frase em volta. */

const PARTICULAS = new Set(["de", "da", "do", "das", "dos", "e", "nao", "informado", "atribuido"]);
const ESPACOS: [RegExp, string[]][] = [
  [/\bprojetos?\b/, ["Projeto"]],
  [/\btarefas?\b/, ["Tarefa"]],
  [/\bcriticidades?\b/, ["Criticidade"]],
  [/\bincidentes?\b/, ["Incidente"]],
  [/\brequisi[cç][oõ]e?s?\b/, ["Requisição"]],
  [/\bchamados?\b/, ["Incidente", "Requisição"]],
];

function filtrar(registros: Registro[], pergunta: string) {
  const alvo = ` ${semAcento(pergunta).replace(/[^a-z0-9]+/g, " ").trim()} `;
  // Pergunta sobre atividades e marcos é respondida pelo detalhe do projeto,
  // não por lista de projetos. Sem esta saída, "quais atividades do projeto X
  // estão em andamento" devolvia os 52 projetos em aberto.
  if (/\batividades?\b|\bmarcos?\b|\betapas?\b|\bsubtarefas?\b|\bparad[oa]s?\b|\btravad[oa]s?\b/.test(alvo)) return null;
  const criterios: string[] = [];
  let escolhidos = registros;

  const espaco = ESPACOS.find(([padrao]) => padrao.test(alvo));
  if (espaco) {
    escolhidos = escolhidos.filter(registro => espaco[1].includes(registro.tipo));
    criterios.push(`espaço = ${espaco[1].join(" ou ")}`);
  }

  // Pessoa: basta um pedaço do nome aparecer inteiro na pergunta ("Ingrid").
  const donos = [...new Set(registros.flatMap(registro => registro.responsaveis))];
  const donosAlvo = donos.filter(dono =>
    semAcento(dono).split(/\s+/).some(parte => parte.length >= 4 && !PARTICULAS.has(parte) && alvo.includes(` ${parte} `)));
  if (donosAlvo.length) {
    escolhidos = escolhidos.filter(registro => registro.responsaveis.some(dono => donosAlvo.includes(dono)));
    criterios.push(`responsável = ${donosAlvo.join(" ou ")}`);
  }

  const areas = [...new Set(registros.map(registro => registro.area).filter(Boolean))];
  const areasAlvo = areas.filter(area => alvo.includes(` ${semAcento(area).replace(/[^a-z0-9]+/g, " ").trim()} `));
  if (areasAlvo.length) {
    escolhidos = escolhidos.filter(registro => areasAlvo.includes(registro.area));
    criterios.push(`área = ${areasAlvo.join(" ou ")}`);
  }

  // "T3", "3o trimestre", "terceiro trimestre" e "2026" viram um filtro.
  const porExtenso: Record<string, string> = { primeiro: "T1", segundo: "T2", terceiro: "T3", quarto: "T4" };
  const trimestres = new Set<string>();
  for (const [palavra, sigla] of Object.entries(porExtenso)) if (alvo.includes(" " + palavra + " trimestre ")) trimestres.add(sigla);
  for (const marca of ["t1", "t2", "t3", "t4"]) if (alvo.includes(" " + marca + " ")) trimestres.add(marca.toUpperCase());
  for (const numero of ["1", "2", "3", "4"]) if (alvo.includes(" " + numero + "o trimestre ") || alvo.includes(" " + numero + " trimestre ")) trimestres.add("T" + numero);
  const anos = [...new Set([...alvo.matchAll(/\b(20\d\d)\b/g)].map(achado => achado[1]))];
  if (trimestres.size || anos.length) {
    escolhidos = escolhidos.filter(registro => registro.priorizacoes.some(marca => {
      const [ano, trimestre] = marca.split("|");
      const trimestreOk = !trimestres.size || trimestres.has(trimestre);
      const anoOk = !anos.length || anos.includes(ano);
      return trimestreOk && anoOk;
    }));
    criterios.push("priorizado em " + [...trimestres].join("/") + (anos.length ? " de " + anos.join("/") : ""));
  }
  // "quantos projetos estão na jornada pós-cirúrgica": o nome cadastrado é
  // "Jornada Pós-Cirúrgico", então a comparação é por prefixo, que atravessa
  // gênero e plural. Exige a palavra "jornada" na pergunta para não pescar
  // registro parecido por acaso.
  if (/\bjornadas?\b/.test(alvo)) {
    const palavras = alvo.trim().split(/\s+/);
    const nomes = [...new Set(registros.filter(registro => registro.tipo === "Jornada").map(registro => registro.titulo))];
    const jornadasAlvo = nomes.filter(nome => tocosDoNome(nome).some(toco => palavras.some(palavra => prefixoComum(toco, palavra) >= 5)));
    if (jornadasAlvo.length) {
      escolhidos = escolhidos.filter(registro => jornadasAlvo.includes(registro.jornada));
      criterios.push(`jornada = ${jornadasAlvo.join(" ou ")}`);
    }
  }

  const rotulos = [...new Set(registros.map(registro => registro.status).filter(Boolean))];
  // Do mais longo para o mais curto: "Backlog de Ideação" antes de "Backlog".
  const statusAlvo = rotulos
    .filter(rotulo => alvo.includes(` ${semAcento(rotulo).replace(/[^a-z0-9]+/g, " ").trim()} `))
    .sort((a, b) => b.length - a.length);
  if (statusAlvo.length) {
    escolhidos = escolhidos.filter(registro => statusAlvo.includes(registro.status));
    criterios.push(`status = ${statusAlvo.join(" ou ")}`);
  } else if (/\b(em aberto|abertos?|abertas?|pendentes?|em andamento|nao concluidos?)\b/.test(alvo)) {
    escolhidos = escolhidos.filter(registro => registro.aberto);
    criterios.push("em aberto (nem concluído nem cancelado)");
  }

  // Só citar o espaço não é filtro: "qual o status do projeto X" cairia aqui e
  // devolveria os 56 projetos como se fossem a resposta. Precisa de pessoa,
  // área, status ou "em aberto". E lista imensa atrapalha mais do que ajuda.
  const soEspaco = criterios.every(criterio => criterio.startsWith("espaço"));
  // Zero com criterio reconhecido e uma resposta legitima ("nenhum"), nao um
  // motivo para devolver a pergunta ao modelo adivinhar.
  if (!criterios.length || soEspaco || escolhidos.length > 80) return null;
  return { criterios, escolhidos };
}

/* ---------- selecao do que e relevante para a pergunta ---------- */

function relevantes(registros: Registro[], pergunta: string) {
  const termos = termosDaPergunta(pergunta);
  if (!termos.length) return [];

  // Sem isto, "quais projetos usam o sistema R9000APRIM" dava a mesma
  // importância a "sistema" e a "R9000APRIM", e a palavra genérica vencia:
  // o projeto certo ficava de fora. Termo raro no acervo pesa mais.
  const peso = new Map<string, number>();
  for (const termo of termos) {
    const frequencia = registros.filter(registro => registro.busca.includes(termo)).length;
    peso.set(termo, frequencia ? Math.max(0.2, Math.log(registros.length / (1 + frequencia))) : 0);
  }

  const pontuados = registros.map(registro => {
    const alvo = semAcento(`${registro.chave} ${registro.titulo}`);
    let nota = 0;
    for (const termo of termos) {
      const valor = peso.get(termo) || 0;
      if (alvo.includes(termo)) nota += 3 * valor;       // bateu no nome ou no codigo
      else if (registro.busca.includes(termo)) nota += valor;
    }
    return { registro, nota };
  }).filter(item => item.nota > 0).sort((a, b) => b.nota - a.nota);
  if (!pontuados.length) return [];

  // O que ficou muito abaixo do melhor é ruído: ocupa contexto (que é pago) e
  // ainda dá margem para o modelo responder sobre o registro errado.
  const corte = pontuados[0].nota / 3;

  const escolhidos: Registro[] = [];
  let usado = 0;
  for (const item of pontuados.filter(item => item.nota >= corte)) {
    if (escolhidos.length >= 8 || usado + item.registro.detalhe.length > TETO_DETALHES) break;
    escolhidos.push(item.registro);
    usado += item.registro.detalhe.length;
  }
  return escolhidos;
}

/* ---------- conversa ---------- */

const REGRAS = [
  "Você é a Eva, a assistente da plataforma interna de gestão de projetos da equipe de Agendas da Hapvida.",
  "",
  "COMO ACHAR A RESPOSTA:",
  "1. Use exclusivamente o CONTEXTO abaixo. Ele é o retrato completo do que está cadastrado na plataforma neste momento.",
  "2. Quem pergunta quase nunca escreve o nome exato. Faça correspondência aproximada: ignore acentos, maiúsculas, plural e gênero. Se o termo da pergunta aparecer em parte do nome, do número do LECOM, do tema ou do sistema, é esse o registro.",
  "3. Se existir a seção RESULTADO DO FILTRO, ela já é a resposta pronta: use exatamente aquele total e aquelas linhas, todas, sem acrescentar nem remover nenhuma. Não confira contra o índice.",
  "4. Sem essa seção, para listar registros copie as linhas do bloco correspondente do ÍNDICE. Cada espaço tem um bloco EM ABERTO e um bloco JA CONCLUIDOS OU CANCELADOS. Não repita o mesmo item duas vezes, não misture os blocos e não escreva nenhuma linha que não esteja lá.",
  "5. Para contagens, totais e percentuais use a seção RESUMOS JA CALCULADOS. Nunca recontar na mão e nunca estimar. Se o número que você usar não bater com a lista que escrever, refaça a lista até bater.",
  "6. Em aberto, em andamento, pendente e ainda não resolvido significam a mesma coisa: status diferente de Concluído e de Cancelado. Os resumos já trazem esse total pronto em cada espaço.",
  "7. Jornada é um agrupador: ela reúne vários projetos, cada um com seu LECOM. Ao perguntarem quantos ou quais projetos estão ligados a uma jornada, responda pelo bloco PROJETOS DESTA JORNADA do detalhe dela, ou pelo RESULTADO DO FILTRO, e liste todos. A jornada em si nunca entra na lista dos projetos dela.",
  "8. Quando perguntarem onde um projeto está parado, o que falta nele, ou pelas atividades e marcos dele, responda pelo bloco ATIVIDADES POR MARCO do detalhe: diga em que marco ele está e liste as atividades em andamento, as que ainda não começaram e as marcadas como ATRASADA, com responsável e prazo. Não responda só com o status.",
  "9. Vocabulário: patamar, etapa, fase, estágio, em que pé está, como está e andamento pedem o campo Status. Quando o registro também tiver Progresso, data de conclusão ou atividades, acrescente isso depois do status, porque é o que a pessoa quer saber em seguida.",
  "9a. O campo Progresso do detalhe já vem calculado pelas atividades (concluídas ÷ total) e pelo status; use sempre esse valor e diga de onde vem. Nunca diga que não tem a informação de progresso quando o campo existe no detalhe.",
  "9b. Se a pessoa contestar ou pedir confirmação (\"tem certeza?\"), volte ao detalhe do registro que está sendo discutido, confira o dado e responda com o valor que está lá, sem pedir desculpas à toa. Só corrija o que disse antes se o detalhe mostrar outro valor.",
  "10. Só diga que não encontrou depois de procurar no índice inteiro. Nesse caso responda que não encontrou esse registro na plataforma e liste 2 ou 3 nomes parecidos que existem, para a pessoa escolher.",
  "11. Nunca invente registros, números, datas, nomes ou status que não estejam no contexto. Não dê opiniões, previsões nem recomendações. Se perguntarem algo sem relação com a plataforma, diga que você só responde sobre o que está cadastrado aqui.",
  "",
  "COMO CHAMAR CADA REGISTRO:",
  "12. Projeto se identifica pelo número do LECOM, escrito assim: LECOM 12345. Quando o projeto ainda não tem número de LECOM cadastrado, use só o título dele.",
  "13. NUNCA escreva os códigos internos, que começam com PRJ- ou CRI- seguidos de letras e números. A equipe não usa esses códigos e eles não podem aparecer na resposta.",
  "14. Incidente e requisição se identificam pelo código do chamado que está no contexto. Tarefa, criticidade e jornada se identificam pelo título.",
  "",
  "COMO ESCREVER A RESPOSTA:",
  "15. Escreva em português do Brasil, sem saudação e sem repetir a pergunta.",
  "16. Comece com uma frase curta que já responde, com o número quando a pergunta for de quantidade, terminando em dois-pontos quando vier uma lista logo depois. Exemplo: Temos 16 projetos ligados à Jornada Pós-Cirúrgico, sendo eles:",
  "17. Depois vem a lista: uma linha por item, cada linha começando com hífen e espaço. Nunca junte vários itens no mesmo parágrafo e nunca separe itens por vírgula dentro de uma linha.",
  "18. Em cada item, o TÍTULO vem primeiro, entre asteriscos duplos; depois de um travessão vem a identificação e no máximo três informações, separadas por espaço-ponto-espaço. Exemplo: - **Protocolo Pós Cirúrgico** — LECOM 12345 · Backlog · Ingrid Nunes",
  "18a. Cada linha tem que ser curta. Não copie a linha inteira do índice: escolha o que a pergunta pediu. Área, jornada, datas de abertura e conclusão e trimestre priorizado só entram quando a pergunta falar deles.",
  "19. Liste TODOS os itens do total que você anunciou: se o total é 16, escreva 16 linhas.",
  "20. Havendo mais de um assunto na resposta, separe com uma linha em branco e um título curto entre asteriscos duplos.",
  "21. Não use tabelas nem blocos de código.",
].join("\n");

// O índice inteiro em toda pergunta sai caro (a conta do Workers AI é por
// tokens processados). Então ele só entra quando é mesmo necessário: se o
// filtro já resolveu, o índice fica de fora; se a pergunta aponta para
// registros específicos, vai a versão curta.
const curta = (registro: Registro) =>
  `- ${registro.chave} | ${registro.titulo} | ${registro.status}${registro.responsaveis.length ? ` | ${registro.responsaveis.join(", ")}` : ""}`;

function montarIndice(registros: Registro[], completo: boolean) {
  const grupos = new Map<string, { abertos: string[]; fechados: string[] }>();
  for (const registro of registros) {
    if (!grupos.has(registro.tipo)) grupos.set(registro.tipo, { abertos: [], fechados: [] });
    const grupo = grupos.get(registro.tipo)!;
    const texto = completo ? registro.linha : curta(registro);
    (registro.aberto ? grupo.abertos : grupo.fechados).push(texto);
  }
  const indice = [...grupos.entries()].map(([tipo, blocos]) => [
    `## ${tipo.toUpperCase()} — EM ABERTO (${blocos.abertos.length}). Lista completa: ao perguntarem o que está em aberto neste espaço, copie estas linhas, todas, sem repetir e sem acrescentar.`,
    blocos.abertos.join("\n") || "(nenhum)",
    `## ${tipo.toUpperCase()} — JA CONCLUIDOS OU CANCELADOS (${blocos.fechados.length})`,
    blocos.fechados.join("\n") || "(nenhum)",
  ].join("\n")).join("\n\n");
  return indice.length > TETO_INDICE ? indice.slice(0, TETO_INDICE) + "\n(...indice truncado)" : indice;
}

/* ---------- continuação da conversa ----------
   "Tem certeza?", "e o responsável dele?": a pergunta não cita o projeto, e palavras
   soltas ("ele", "progresso") casavam com registros quaisquer. Quando a pergunta é
   curta e de continuação, o projeto em foco é o da conversa: os LECOMs citados na
   última resposta da Eva ou o que a última pergunta da pessoa apontava. */
const CONTINUACAO = /\b(ele|ela|eles|elas|dele|dela|deles|delas|nele|nela|esse|essa|esses|essas|desse|dessa|isso|disso|certeza|mesmo|tambem|certo|correto|confirma|confirmar)\b/;
function registrosEmFoco(registros: Registro[], pergunta: string, historico: { role: string; content: string }[]) {
  const alvo = semAcento(pergunta).replace(/[^a-z0-9\s]+/g, " ").trim();
  const palavras = alvo ? alvo.split(/\s+/) : [];
  if (!historico.length || palavras.length > 14 || !CONTINUACAO.test(alvo) || /lecom\s*\d/.test(alvo)) return [];
  // Do mais recente para o mais antigo: primeiro o que a Eva citou, depois o que a pessoa perguntou.
  for (const mensagem of [...historico].reverse()) {
    if (mensagem.role === "assistant") {
      const numeros = [...new Set([...mensagem.content.matchAll(/LECOM\s*([\d.]{4,})/gi)].map(achado => achado[1].replace(/\.+$/, "")))];
      const citados = registros.filter(registro => registro.tipo === "Projeto" && numeros.some(numero => registro.chave.replace(/\s+/g, "") === "LECOM" + numero));
      if (citados.length) return citados.slice(0, 2);
    } else {
      const apontados = relevantes(registros, mensagem.content);
      if (apontados.length && apontados.length <= 2) return apontados;
    }
  }
  return [];
}

export async function responder(ai: AiBinding, db: D1Database, pergunta: string, historico: { role: string; content: string }[]) {
  const { registros, resumos } = await montarRetrato(db);
  const filtro = CONTINUACAO.test(semAcento(pergunta)) && (historico || []).length && pergunta.split(/\s+/).length <= 14 ? null : filtrar(registros, pergunta);
  const anteriores = (historico || [])
    .filter(item => item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string")
    .slice(-6)
    .map(item => ({ role: item.role, content: item.content.slice(0, 1200) }));
  // Pergunta de continuação: o detalhe do projeto da conversa vem na frente.
  const emFoco = registrosEmFoco(registros, pergunta, anteriores);
  let escolhidos = emFoco.length ? emFoco : relevantes(registros, pergunta);

  const blocoFiltro = filtro ? [
    "## RESULTADO DO FILTRO (calculado pelo sistema, já conferido — esta é a resposta)",
    `Critérios reconhecidos na pergunta: ${filtro.criterios.join("; ")}`,
    `Total: ${filtro.escolhidos.length}`,
    ...filtro.escolhidos.map(registro => registro.linha),
  ].join("\n") : "";

  // Com o filtro resolvido, o detalhe só serve se a pergunta apontar para
  // pouca coisa; senão é peso morto.
  if (filtro) escolhidos = escolhidos.slice(0, 3);
  const indice = filtro ? "" : montarIndice(registros, escolhidos.length === 0);

  const contexto = [
    REGRAS,
    "",
    `Hoje é ${hojeISO()}.`,
    "",
    "# CONTEXTO",
    resumos,
    blocoFiltro ? `\n${blocoFiltro}` : "",
    indice ? `\n${indice}` : "",
    escolhidos.length ? `\n## DETALHE COMPLETO DOS REGISTROS RELACIONADOS A PERGUNTA\n${escolhidos.map(registro => registro.detalhe).join("\n\n")}` : "",
  ].join("\n");

  // So as ultimas trocas, e curtas: da continuidade ("e o dele?") sem inchar
  // a janela. Vem do navegador e morre aqui — nada e gravado.

  const saida = await ai.run(MODELO, {
    messages: [
      { role: "system", content: contexto },
      ...anteriores,
      { role: "user", content: pergunta },
    ],
    // Lista de 20 itens não pode ser cortada no meio.
    max_tokens: 2200,
    temperature: 0.1,
  });

  const resposta = String(saida?.response || "").trim();
  return {
    answer: resposta || "Não consegui montar uma resposta agora. Tente reformular a pergunta.",
    usados: escolhidos.map(registro => `${registro.tipo} ${registro.chave}`),
    tamanhoContexto: contexto.length,
  };
}
