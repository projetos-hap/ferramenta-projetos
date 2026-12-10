import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const portalUsers = sqliteTable(
  "portal_users",
  {
    id: text("id").primaryKey(),
    platformUserId: text("platform_user_id").notNull(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    status: text("status", { enum: ["PENDING", "APPROVED", "DENIED", "DISABLED"] }).notNull().default("PENDING"),
    role: text("role", { enum: ["OWNER", "ADMIN", "USER", "CORPORATE"] }).notNull().default("USER"),
    requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
    reviewedAt: integer("reviewed_at", { mode: "timestamp_ms" }),
    reviewedBy: text("reviewed_by"),
  },
  table => [
    uniqueIndex("uq_portal_users_platform_user_id").on(table.platformUserId),
    uniqueIndex("uq_portal_users_email").on(table.email),
    index("idx_portal_users_status_requested_at").on(table.status, table.requestedAt),
  ],
);

export const accessAudit = sqliteTable(
  "access_audit",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").notNull(),
    targetUserId: text("target_user_id"),
    action: text("action").notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [index("idx_access_audit_actor_occurred_at").on(table.actorUserId, table.occurredAt)],
);

export const accessEvents = sqliteTable(
  "access_events",
  {
    id: text("id").primaryKey(),
    platformUserId: text("platform_user_id"),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    outcome: text("outcome", { enum: ["SUCCESS", "PENDING", "DENIED", "DISABLED"] }).notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [index("idx_access_events_occurred_at").on(table.occurredAt)],
);

export const activityLog = sqliteTable(
  "activity_log",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").notNull(),
    actorName: text("actor_name").notNull(),
    actorEmail: text("actor_email").notNull(),
    type: text("type").notNull(),
    message: text("message").notNull(),
    target: text("target"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [index("idx_activity_log_created_at").on(table.createdAt)],
);

export const projectRecords = sqliteTable(
  "project_records",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    area: text("area").notNull(),
    status: text("status").notNull().default("Backlog"),
    type: text("type").notNull().default("Projeto"),
    lecom: text("lecom"),
    owner: text("owner").notNull(),
    description: text("description").notNull().default(""),
    data: text("data").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
  },
  table => [
    uniqueIndex("uq_project_records_code").on(table.code),
    index("idx_project_records_status_updated_at").on(table.status, table.updatedAt),
  ],
);

export const customOptions = sqliteTable(
  "custom_options",
  {
    id: text("id").primaryKey(),
    field: text("field").notNull(),
    value: text("value").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("created_by").notNull(),
  },
  table => [uniqueIndex("uq_custom_options_field_value").on(table.field, table.value)],
);

export const notificationReads = sqliteTable(
  "notification_reads",
  {
    id: text("id").primaryKey(),
    activityId: text("activity_id").notNull(),
    platformUserId: text("platform_user_id").notNull(),
    readAt: integer("read_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [uniqueIndex("uq_notification_reads_activity_user").on(table.activityId, table.platformUserId)],
);

export const projectMilestones = sqliteTable(
  "project_milestones",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    status: text("status").notNull().default("Pendente"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [
    index("idx_project_milestones_project_position").on(table.projectId, table.position),
    index("idx_project_milestones_project_name").on(table.projectId, table.name),
  ],
);

export const projectTasks = sqliteTable(
  "project_tasks",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    milestoneId: text("milestone_id"),
    title: text("title").notNull(),
    owner: text("owner"),
    plannedStart: text("planned_start"),
    actualStart: text("actual_start"),
    plannedEnd: text("planned_end"),
    actualEnd: text("actual_end"),
    dueDate: text("due_date"),
    priority: text("priority"),
    blockers: text("blockers"),
    status: text("status", { enum: ["A iniciar", "Em andamento", "Em atraso", "Concluído"] }).notNull().default("A iniciar"),
    position: integer("position").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [index("idx_project_tasks_project_milestone").on(table.projectId, table.milestoneId)],
);

export const projectStatusReports = sqliteTable(
  "project_status_reports",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    executionPlan: text("execution_plan").notNull().default(""),
    risks: text("risks").notNull().default(""),
    nextActivities: text("next_activities").notNull().default(""),
    observations: text("observations").notNull().default(""),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    updatedBy: text("updated_by").notNull(),
  },
  table => [uniqueIndex("uq_project_status_reports_project").on(table.projectId)],
);

// Tarefas do dia a dia da equipe. Tabela própria: os campos e o ciclo de vida
// são diferentes dos projetos, e o vínculo com projeto é opcional.
export const teamTasks = sqliteTable(
  "team_tasks",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    owner: text("owner").notNull().default(""),
    priority: text("priority").notNull().default(""),
    status: text("status", { enum: ["Backlog de Ideação", "Em andamento", "Concluído", "Cancelado", "Stand-by"] }).notNull().default("Backlog de Ideação"),
    projectId: text("project_id"),
    plannedStart: text("planned_start"),
    actualStart: text("actual_start"),
    plannedEnd: text("planned_end"),
    actualEnd: text("actual_end"),
    deliveries: text("deliveries").notNull().default(""),
    observations: text("observations").notNull().default(""),
    risks: text("risks").notNull().default(""),
    blockers: text("blockers").notNull().default(""),
    data: text("data").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("created_by").notNull().default(""),
    updatedBy: text("updated_by").notNull().default(""),
  },
  table => [
    uniqueIndex("uq_team_tasks_code").on(table.code),
    index("idx_team_tasks_status").on(table.status),
    index("idx_team_tasks_project").on(table.projectId),
  ],
);

// Subtarefas de uma tarefa da equipe. Alimentam o progresso geral da tarefa;
// as canceladas ficam fora do cálculo.
export const teamSubtasks = sqliteTable(
  "team_subtasks",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    title: text("title").notNull(),
    priority: text("priority").notNull().default(""),
    status: text("status", { enum: ["Pendente", "Em andamento", "Concluído", "Cancelado"] }).notNull().default("Pendente"),
    owner: text("owner").notNull().default(""),
    plannedStart: text("planned_start"),
    actualStart: text("actual_start"),
    plannedEnd: text("planned_end"),
    actualEnd: text("actual_end"),
    data: text("data").notNull().default("{}"),
    position: integer("position").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [index("idx_team_subtasks_task").on(table.taskId, table.position)],
);

// Notificações dirigidas a uma pessoa. Separadas do activity_log, que segue
// sendo o histórico geral de edições da plataforma.
export const userNotifications = sqliteTable(
  "user_notifications",
  {
    id: text("id").primaryKey(),
    recipientEmail: text("recipient_email").notNull(),
    actorName: text("actor_name").notNull(),
    type: text("type").notNull(),
    message: text("message").notNull(),
    target: text("target"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    readAt: integer("read_at", { mode: "timestamp_ms" }),
  },
  table => [index("idx_user_notifications_recipient").on(table.recipientEmail, table.createdAt)],
);

// Criticidades: pauta quente que precisa ficar sob o olhar da gestão. Fica
// separada das tarefas do dia a dia justamente para não se diluir na lista.
export const criticalTopics = sqliteTable(
  "critical_topics",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    subject: text("subject").notNull(),
    description: text("description").notNull().default(""),
    triggeredAt: text("triggered_at"),
    requester: text("requester").notNull().default(""),
    owner: text("owner").notNull().default(""),
    areas: text("areas").notNull().default(""),
    priority: text("priority", { enum: ["Baixa", "Média", "Alta", "Urgente"] }).notNull().default("Média"),
    status: text("status", { enum: ["Há pendências", "Concluído", "Cancelado"] }).notNull().default("Há pendências"),
    observations: text("observations").notNull().default(""),
    criticalPoints: text("critical_points").notNull().default(""),
    data: text("data").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("created_by").notNull().default(""),
    updatedBy: text("updated_by").notNull().default(""),
  },
  table => [
    uniqueIndex("uq_critical_topics_code").on(table.code),
    index("idx_critical_topics_status").on(table.status),
  ],
);

// Ações de um assunto crítico. Alimentam o progresso geral; as canceladas
// ficam fora do cálculo, como acontece nas subtarefas.
export const criticalActions = sqliteTable(
  "critical_actions",
  {
    id: text("id").primaryKey(),
    topicId: text("topic_id").notNull(),
    title: text("title").notNull(),
    priority: text("priority").notNull().default(""),
    status: text("status", { enum: ["Pendente", "Em andamento", "Concluído", "Cancelado"] }).notNull().default("Pendente"),
    owner: text("owner").notNull().default(""),
    startDate: text("start_date"),
    dueDate: text("due_date"),
    data: text("data").notNull().default("{}"),
    position: integer("position").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [index("idx_critical_actions_topic").on(table.topicId, table.position)],
);

// Colunas dos quadros Kanban de Tarefas e Criticidades. Guarda a lista
// completa (não só as adicionadas depois), para que ordem e nome de todas
// as colunas venham de um único lugar e possam ser reorganizadas.
export const boardStatuses = sqliteTable(
  "board_statuses",
  {
    id: text("id").primaryKey(),
    board: text("board", { enum: ["tasks", "critical"] }).notNull(),
    label: text("label").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [
    uniqueIndex("uq_board_statuses").on(table.board, table.label),
    index("idx_board_statuses_board").on(table.board, table.position),
  ],
);

// Incidentes e Requisições compartilham a mesma estrutura; "kind" separa os
// dois espaços. Cada registro tem suas atualizações, que alimentam o progresso.
export const serviceTickets = sqliteTable(
  "service_tickets",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["incident", "request"] }).notNull(),
    code: text("code").notNull(),
    ticketCode: text("ticket_code").notNull().default(""),
    theme: text("theme").notNull(),
    requester: text("requester").notNull().default(""),
    occurredAt: text("occurred_at"),
    systems: text("systems").notNull().default(""),
    priority: integer("priority"),
    status: text("status").notNull(),
    owner: text("owner").notNull().default(""),
    openedAt: text("opened_at"),
    dueAt: text("due_at"),
    observations: text("observations").notNull().default(""),
    blockers: text("blockers").notNull().default(""),
    data: text("data").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("created_by").notNull().default(""),
    updatedBy: text("updated_by").notNull().default(""),
  },
  table => [
    uniqueIndex("uq_service_tickets_code").on(table.code),
    index("idx_service_tickets_kind").on(table.kind, table.status),
  ],
);

export const ticketUpdates = sqliteTable(
  "ticket_updates",
  {
    id: text("id").primaryKey(),
    ticketId: text("ticket_id").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    owner: text("owner").notNull().default(""),
    status: text("status").notNull(),
    startDate: text("start_date"),
    endDate: text("end_date"),
    notes: text("notes").notNull().default(""),
    data: text("data").notNull().default("{}"),
    position: integer("position").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  table => [index("idx_ticket_updates_ticket").on(table.ticketId, table.position)],
);
