import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { fenced, issueDetail, issueLine, timeEntryLine, type Issue, type TimeEntry } from "../format.js";
import * as lookup from "../lookup.js";
import { get, getAll, type Params } from "../redmine.js";
import { date, handle, ref } from "./util.js";

const READ = { readOnlyHint: true, openWorldHint: true };

export function registerReadTools(server: McpServer) {
  server.registerTool(
    "list_issues",
    {
      title: "Listar tickets",
      description:
        "Lista tickets según filtros, uno por línea: número | [tipo] estado | prioridad | asunto | asignado | vencimiento | proyecto. " +
        "En assignee / author, \"me\" es el usuario actual; para indicar a otra persona por su nombre hay que pasar también project. " +
        "Para filtrar por campos personalizados o por fecha de creación usa redmine_request con GET /issues.json.",
      inputSchema: {
        project: ref.optional().describe("Nombre, identificador o id del proyecto"),
        assignee: ref.optional().describe("Asignado a: me, nombre de un miembro o id"),
        author: ref.optional().describe("Autor: me, nombre de un miembro o id"),
        status: ref.default("open").describe("open (abiertos, por defecto), closed, all, o nombre/id de un estado"),
        tracker: ref.optional().describe("Nombre o id del tipo de ticket"),
        keyword: z.string().optional().describe("Texto que contiene el asunto"),
        due_before: date.optional().describe("Vencimiento en esta fecha o antes"),
        updated_since: date.optional().describe("Actualizados en esta fecha o después"),
        sort: z.string().default("updated_on:desc").describe("Orden, por ejemplo updated_on:desc, due_date, priority:desc"),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
      },
      annotations: READ,
    },
    handle(async (a) => {
      const project = a.project !== undefined ? await lookup.resolveProject(a.project) : undefined;
      const status = String(a.status).trim().toLowerCase();
      const params: Params = {
        project_id: project?.id,
        status_id: status === "open" ? "open" : status === "closed" ? "closed" : status === "all" ? "*" : await lookup.resolveStatus(a.status),
        tracker_id: a.tracker !== undefined ? await lookup.resolveTracker(a.tracker, project?.id) : undefined,
        assigned_to_id: a.assignee === undefined ? undefined : lookup.isMe(a.assignee) ? "me" : await lookup.resolveUser(a.assignee, project?.id),
        author_id: a.author === undefined ? undefined : lookup.isMe(a.author) ? "me" : await lookup.resolveUser(a.author, project?.id),
        subject: a.keyword ? `~${a.keyword}` : undefined,
        due_date: a.due_before ? `<=${a.due_before}` : undefined,
        updated_on: a.updated_since ? `>=${a.updated_since}` : undefined,
        sort: a.sort,
        limit: a.limit,
        offset: a.offset,
      };
      const res = await get<{ issues: Issue[]; total_count: number }>("issues.json", params);
      if (!res.issues.length) return "No hay tickets que cumplan estos filtros";
      const range = `mostrando del ${a.offset + 1} al ${a.offset + res.issues.length}`;
      const more = a.offset + res.issues.length < res.total_count ? `; hay más, sigue con offset=${a.offset + res.issues.length}` : "";
      return fenced(`Total: ${res.total_count} tickets, ${range}${more}\n${res.issues.map(issueLine).join("\n")}`);
    }),
  );

  server.registerTool(
    "get_issue",
    {
      title: "Ver un ticket",
      description: "Devuelve un ticket completo: campos, descripción, campos personalizados, subtareas, relaciones, adjuntos (con su id), seguidores e historial de notas.",
      inputSchema: {
        issue_id: z.number().int(),
        include_history: z.boolean().default(true).describe("Incluir el historial y las notas"),
      },
      annotations: READ,
    },
    handle(async ({ issue_id, include_history }) => {
      const include = ["children", "relations", "attachments", "watchers", ...(include_history ? ["journals"] : [])].join(",");
      const { issue } = await get<{ issue: Issue }>(`issues/${issue_id}.json`, { include });
      return fenced(issueDetail(issue));
    }),
  );

  server.registerTool(
    "list_projects",
    {
      title: "Listar proyectos",
      description: "Lista los proyectos a los que tienes acceso: identificador | nombre | proyecto padre | id.",
      inputSchema: { keyword: z.string().optional().describe("Texto que contiene el nombre o el identificador") },
      annotations: READ,
    },
    handle(async ({ keyword }) => {
      const all = await lookup.projects();
      const k = keyword?.trim().toLowerCase();
      const list = k ? all.filter((p) => p.name.toLowerCase().includes(k) || p.identifier.toLowerCase().includes(k)) : all;
      if (!list.length) return "No hay proyectos que coincidan";
      return fenced(
        `${list.length} proyectos\n` +
          list.map((p) => [p.identifier, p.name, p.parent ? `padre: ${p.parent.name}` : "", `id ${p.id}`].filter(Boolean).join(" | ")).join("\n"),
      );
    }),
  );

  server.registerTool(
    "get_project_options",
    {
      title: "Ver las opciones de un proyecto",
      description:
        "Lista los tipos, estados, prioridades, miembros (a quién se puede asignar), versiones, categorías, campos personalizados y actividades de un proyecto. " +
        "Consúltalo antes de crear o cambiar un ticket si no sabes qué valores admite.",
      inputSchema: { project: ref.describe("Nombre, identificador o id del proyecto") },
      annotations: READ,
    },
    handle(async ({ project }) => {
      const p = await lookup.resolveProject(project);
      const soft = <T>(promise: Promise<T>) => promise.catch(() => null);
      const [detail, statuses, priorities, members, versions] = await Promise.all([
        lookup.projectDetail(p.id),
        lookup.statuses(),
        lookup.priorities(),
        soft(lookup.members(p.id)),
        soft(lookup.versions(p.id)),
      ]);
      const names = (list?: { id: number; name: string }[] | null) =>
        list === null ? "(no disponible; puede que no tengas permiso)" : list?.length ? list.map((x) => `${x.name} (${x.id})`).join(", ") : "(ninguno)";
      const lines = [
        `Proyecto: ${detail.name} (identificador ${detail.identifier}, id ${detail.id})`,
        `Tipos: ${names(detail.trackers)}`,
        `Estados (a cuáles se puede pasar depende del flujo de trabajo): ${names(statuses)}`,
        `Prioridades: ${names(priorities)}`,
        `Miembros: ${members === null ? names(null) : members.map((m) => `${m.name} (${m.id}, ${m.roles.join("/")})`).join(", ") || "(ninguno)"}`,
        `Versiones: ${versions === null ? names(null) : versions.filter((v) => v.status !== "closed").map((v) => `${v.name} (${v.id}${v.due_date ? `, ${v.due_date}` : ""})`).join(", ") || "(ninguna)"}`,
        `Categorías: ${names(detail.issue_categories)}`,
        `Actividades de imputación: ${names(await lookup.activities(p.id))}`,
        `Campos personalizados: ${detail.issue_custom_fields === undefined ? "(esta versión de Redmine no los da; usa directamente el id del campo)" : names(detail.issue_custom_fields)}`,
        `Módulos activos: ${detail.enabled_modules?.map((m) => m.name).join(", ") ?? "(desconocido)"}`,
      ];
      return fenced(lines.join("\n"));
    }),
  );

  server.registerTool(
    "list_time_entries",
    {
      title: "Listar imputaciones de tiempo",
      description: "Lista imputaciones de tiempo y suma las horas: fecha | horas | persona | actividad | ticket o proyecto | comentario | id. En user, \"me\" es el usuario actual.",
      inputSchema: {
        user: ref.optional().describe("me, nombre de un miembro o id"),
        project: ref.optional(),
        issue_id: z.number().int().optional(),
        from: date.optional(),
        to: date.optional(),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: READ,
    },
    handle(async (a) => {
      const project = a.project !== undefined ? await lookup.resolveProject(a.project) : undefined;
      const params: Params = {
        project_id: project?.id,
        issue_id: a.issue_id,
        user_id: a.user === undefined ? undefined : lookup.isMe(a.user) ? "me" : await lookup.resolveUser(a.user, project?.id),
        from: a.from,
        to: a.to,
      };
      const entries = await getAll<TimeEntry>("time_entries.json", "time_entries", params, a.limit);
      if (!entries.length) return "No hay imputaciones que cumplan estos filtros";
      const total = entries.reduce((sum, t) => sum + t.hours, 0);
      return fenced(`${entries.length} imputaciones, ${Math.round(total * 100) / 100} horas en total\n${entries.map(timeEntryLine).join("\n")}`);
    }),
  );
}
