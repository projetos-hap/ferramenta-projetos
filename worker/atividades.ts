// Regras de status das atividades dos marcos, usadas pelo servidor e pela Eva.
export const activityStatuses = new Set(["A iniciar", "Em andamento", "Em atraso", "Concluído"]);
// "Em atraso" é calculado pelas datas, com a mesma regra dos faróis da tela:
// início (previsto x real) e término (previsto x real). Só vale para atividade
// não concluída. Hoje é a data no Brasil (UTC-3), não a do servidor.
export const hojeNoBrasil = () => new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
export function statusDaAtividade(linha: Record<string, any>, hoje: string) {
  const dia = (valor: unknown) => String(valor || "").slice(0, 10);
  const status = String(linha.status || "");
  if (!activityStatuses.has(status) || status === "Concluído") return status;
  const inicioPrevisto = dia(linha.planned_start), inicioReal = dia(linha.actual_start);
  const terminoPrevisto = dia(linha.planned_end || linha.due_date), terminoReal = dia(linha.actual_end);
  // Já começou (Em andamento) não conta como início atrasado, como no farol.
  const inicioAtrasado = Boolean(inicioPrevisto) && !inicioReal && status !== "Em andamento" && inicioPrevisto < hoje;
  const terminoAtrasado = Boolean(terminoPrevisto) && !terminoReal && terminoPrevisto < hoje;
  if (inicioAtrasado || terminoAtrasado) return "Em atraso";
  // "Em atraso" guardado, mas as datas não indicam atraso: com datas o status é sempre
  // calculado; sem datas, vale o que foi marcado à mão.
  if (status === "Em atraso" && (inicioPrevisto || terminoPrevisto)) return inicioReal ? "Em andamento" : "A iniciar";
  return status;
}
// O atraso não é guardado quando a atividade tem datas: guarda-se o status de base.
// Preencher a data de término real conclui a atividade. A regra vale no momento em que a data é
// preenchida (atividade nova, ou que ainda não tinha data de término real): quem reabre uma atividade
// que já tinha a data, mudando o status à mão, não é desfeito.
export function statusParaGravar(status: string, datas: { plannedStart?: string; plannedEnd?: string; dueDate?: string; actualStart?: string; actualEnd?: string }, terminoRealNovo = true) {
  if (terminoRealNovo && String(datas.actualEnd || "").trim()) return "Concluído";
  if (status !== "Em atraso" || !(datas.plannedStart || datas.plannedEnd || datas.dueDate)) return status;
  return datas.actualStart ? "Em andamento" : "A iniciar";
}
