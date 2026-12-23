import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BULK_CONFIRM_THRESHOLD } from "../config.js";
import { guarded } from "../confirm.js";
import { fenced, issueLine, type Issue } from "../format.js";
import * as lookup from "../lookup.js";
import { get, post, put, RedmineError, webUrl } from "../redmine.js";
import { date, handle, isNone, ref, today } from "./util.js";

const clearableDate = z.union([date, z.literal("")]).describe("AAAA-MM-DD; cadena vacía para borrarla");

const customFields = z
  .array(z.object({ field: ref.describe("Nombre o id del campo personalizado"), value: z.union([z.string(), z.array(z.string())]) }))
  .describe("Valores de campos personalizados; los nombres se consultan con get_project_options");

const editable = {
  subject: z.string().min(1).optional(),
  description: z.string().optional(),
  status: ref.optional().describe("Nombre o id del estado"),
  priority: ref.optional().describe("Nombre o id de la prioridad"),
  assignee: ref.optional().describe("me, nombre de un miembro o id; none para dejarlo sin asignar"),
  category: ref.optional().describe("Nombre o id de la categoría; none para quitarla"),
  version: ref.optional().describe("Nombre o id de la versión; none para quitarla"),
  parent_issue_id: z.number().int().nullable().optional().describe("Número del ticket padre; null para quitarlo"),
  start_date: clearableDate.optional(),
  due_date: clearableDate.optional(),
  estimated_hours: z.number().min(0).nullable().optional(),
  done_ratio: z.number().int().min(0).max(100).optional(),
  is_private: z.boolean().optional(),
  custom_fields: customFields.optional(),
};

type Editable = {
  [K in keyof typeof editable]?: z.infer<(typeof editable)[K]>;
};

// Resolves names to ids and builds the `issue` payload Redmine expects.
async function buildPayload(a: Editable & { tracker?: string | number }, projectId: number) {
  const issue: Record<string, unknown> = {};
  if (a.subject !== undefined) issue.subject = a.subject;
  if (a.description !== undefined) issue.description = a.description;
  if (a.tracker !== undefined) issue.tracker_id = await lookup.resolveTracker(a.tracker, projectId);
  if (a.status !== undefined) issue.status_id = await lookup.resolveStatus(a.status);
  if (a.priority !== undefined) issue.priority_id = await lookup.resolvePriority(a.priority);
  if (a.assignee !== undefined) issue.assigned_to_id = isNone(a.assignee) ? "" : await lookup.resolveUser(a.assignee, projectId);
  if (a.category !== undefined) issue.category_id = isNone(a.category) ? "" : await lookup.resolveCategory(a.category, projectId);
  if (a.version !== undefined) issue.fixed_version_id = isNone(a.version) ? "" : await lookup.resolveVersion(a.version, projectId);
  if (a.parent_issue_id !== undefined) issue.parent_issue_id = a.parent_issue_id ?? "";
  if (a.start_date !== undefined) issue.start_date = a.start_date;
  if (a.due_date !== undefined) issue.due_date = a.due_date;
  if (a.estimated_hours !== undefined) issue.estimated_hours = a.estimated_hours ?? "";
  if (a.done_ratio !== undefined) issue.done_ratio = a.done_ratio;
  if (a.is_private !== undefined) issue.is_private = a.is_private;
  if (a.custom_fields?.length) issue.custom_fields = await lookup.resolveCustomFields(a.custom_fields, projectId);
  return issue;
}

const FIELDS: [string, (i: Issue) => unknown][] = [
  ["Proyecto", (i) => i.project.name],
  ["Tipo", (i) => i.tracker.name],
  ["Asunto", (i) => i.subject],
  ["Estado", (i) => i.status.name],
  ["Prioridad", (i) => i.priority.name],
  ["Asignado a", (i) => i.assigned_to?.name ?? "Sin asignar"],
  ["Categoría", (i) => i.category?.name ?? "(ninguna)"],
  ["Versión", (i) => i.fixed_version?.name ?? "(ninguna)"],
  ["Padre", (i) => (i.parent ? `#${i.parent.id}` : "(ninguno)")],
  ["Inicio", (i) => i.start_date ?? "(ninguna)"],
  ["Vence", (i) => i.due_date ?? "(ninguna)"],
  ["Realizado", (i) => `${i.done_ratio ?? 0}%`],
  ["Estimado", (i) => (i.estimated_hours ? `${i.estimated_hours}h` : "(ninguno)")],
];

function diff(before: Issue, after: Issue): string[] {
  const out = FIELDS.filter(([, f]) => f(before) !== f(after)).map(([label, f]) => `${label}: ${f(before)} → ${f(after)}`);
  if ((before.description ?? "") !== (after.description ?? "")) out.push("Descripción: actualizada");
  const old = new Map((before.custom_fields ?? []).map((c) => [c.id, JSON.stringify(c.value)]));
  for (const c of after.custom_fields ?? []) {
    if (old.get(c.id) !== JSON.stringify(c.value)) out.push(`${c.name}: ${[c.value].flat().join(", ") || "(vacío)"}`);
  }
  return out;
}

// Redmine silently ignores some changes (e.g. a status the workflow does not allow).
function ignored(payload: Record<string, unknown>, after: Issue): string[] {
  const out: string[] = [];
  if (payload.status_id !== undefined && after.status.id !== payload.status_id) out.push("Estado (puede que el flujo de trabajo no permita a tu rol pasar a ese estado)");
  if (payload.tracker_id !== undefined && after.tracker.id !== payload.tracker_id) out.push("Tipo");
  if (typeof payload.assigned_to_id === "number" && after.assigned_to?.id !== payload.assigned_to_id) out.push("Asignado a");
  return out;
}

const fetchIssue = async (id: number) => (await get<{ issue: Issue }>(`issues/${id}.json`)).issue;

export function registerWriteTools(server: McpServer) {
  server.registerTool(
    "create_issue",
    {
      title: "Crear un ticket",
      description: "Crea un ticket en un proyecto. Los campos con opciones admiten nombre o id; si no sabes qué valores hay, consulta antes get_project_options.",
      inputSchema: {
        project: ref.describe("Nombre, identificador o id del proyecto"),
        tracker: ref.optional().describe("Nombre o id del tipo; si se omite, el tipo por defecto del proyecto"),
        ...editable,
        subject: z.string().min(1),
        watchers: z.array(ref).optional().describe("Seguidores: nombres de miembros o ids"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handle(async (a) => {
      const project = await lookup.resolveProject(a.project);
      const issue = await buildPayload(a, project.id);
      issue.project_id = project.id;
      if (a.watchers?.length) issue.watcher_user_ids = await Promise.all(a.watchers.map((w) => lookup.resolveUser(w, project.id)));
      const res = await post<{ issue: Issue }>("issues.json", { issue });
      return fenced(`✓ Creado ${issueLine(res.issue)}\n${webUrl(`issues/${res.issue.id}`)}`);
    }),
  );

  server.registerTool(
    "update_issue",
    {
      title: "Cambiar un ticket",
      description:
        "Cambia campos de un ticket o añade una nota (notes). Pasa solo los campos que cambian. Devuelve cada campo como \"antes → después\". " +
        "Mover el ticket a otro proyecto o cambiar su tipo necesita la confirmación del usuario. Para cambiar varios tickets a la vez usa bulk_update_issues.",
      inputSchema: {
        issue_id: z.number().int(),
        ...editable,
        notes: z.string().optional().describe("Nota que se añade"),
        private_notes: z.boolean().optional().describe("Marcar la nota como privada"),
        project: ref.optional().describe("Mover a otro proyecto (necesita confirmación)"),
        tracker: ref.optional().describe("Cambiar el tipo (necesita confirmación)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handle(async (a) => {
      const before = await fetchIssue(a.issue_id);
      const target = a.project !== undefined ? await lookup.resolveProject(a.project) : undefined;
      const projectId = target?.id ?? before.project.id;
      const issue = await buildPayload(a, projectId);
      if (target && target.id !== before.project.id) issue.project_id = target.id;
      if (a.notes) issue.notes = a.notes;
      if (a.private_notes !== undefined) issue.private_notes = a.private_notes;
      if (!Object.keys(issue).length) return "No se ha indicado ningún campo que cambiar";

      const run = async () => {
        await put(`issues/${a.issue_id}.json`, { issue });
        const after = await fetchIssue(a.issue_id);
        const changes = diff(before, after);
        if (a.notes) changes.push("Nota añadida");
        const skipped = ignored(issue, after);
        return fenced(
          [
            `✓ Actualizado #${a.issue_id} ${after.subject}`,
            ...(changes.length ? changes.map((c) => `- ${c}`) : ["- (ningún campo ha cambiado)"]),
            ...(skipped.length ? [`⚠ Estos cambios no se han aplicado: ${skipped.join(", ")}`] : []),
          ].join("\n"),
        );
      };

      const moving = issue.project_id !== undefined;
      const retracking = issue.tracker_id !== undefined && issue.tracker_id !== before.tracker.id;
      if (!moving && !retracking) return run();
      const what = [moving && `mover al proyecto "${target!.name}"`, retracking && "cambiar el tipo"].filter(Boolean).join(" y ");
      return guarded(server, { title: `#${a.issue_id}: ${what}`, preview: `Ticket: ${issueLine(before)}` }, run);
    }),
  );

  server.registerTool(
    "bulk_update_issues",
    {
      title: "Cambiar varios tickets",
      description:
        `Cambia los mismos campos en varios tickets a la vez (estado, asignado, prioridad, versión, vencimiento, % realizado, nota). ` +
        `Úsala siempre para dos o más tickets en lugar de llamar a update_issue uno a uno. Con ${BULK_CONFIRM_THRESHOLD} tickets o más necesita la confirmación del usuario.`,
      inputSchema: {
        issue_ids: z.array(z.number().int()).min(1).max(200),
        status: editable.status,
        priority: editable.priority,
        assignee: editable.assignee,
        version: editable.version,
        due_date: editable.due_date,
        done_ratio: editable.done_ratio,
        notes: z.string().optional().describe("Nota que se añade a cada ticket"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handle(async (a) => {
      const ids = [...new Set(a.issue_ids)];
      const { issue_ids: _, notes, ...fields } = a;
      if (!notes && Object.values(fields).every((v) => v === undefined)) return "No se ha indicado ningún campo que cambiar";

      const issues = await Promise.all(ids.map(fetchIssue));
      // Names resolve per project (members and versions differ between projects).
      const payloads = new Map<number, Record<string, unknown>>();
      for (const i of issues) {
        const p = await buildPayload(fields, i.project.id);
        if (notes) p.notes = notes;
        payloads.set(i.id, p);
      }

      const summary = [
        fields.status !== undefined && `Estado → ${fields.status}`,
        fields.priority !== undefined && `Prioridad → ${fields.priority}`,
        fields.assignee !== undefined && `Asignado a → ${fields.assignee}`,
        fields.version !== undefined && `Versión → ${fields.version}`,
        fields.due_date !== undefined && `Vence → ${fields.due_date || "(se borra)"}`,
        fields.done_ratio !== undefined && `Realizado → ${fields.done_ratio}%`,
        notes && `Nota: ${notes}`,
      ].filter(Boolean);

      const run = async () => {
        const ok: string[] = [];
        const failed: string[] = [];
        for (const i of issues) {
          try {
            await put(`issues/${i.id}.json`, { issue: payloads.get(i.id) });
            ok.push(`#${i.id}`);
          } catch (e) {
            failed.push(`#${i.id}: ${e instanceof RedmineError ? e.message : e}`);
          }
        }
        return [
          `✓ Cambiados ${ok.length} tickets: ${ok.join(", ") || "(ninguno)"}`,
          ...(failed.length ? [`✗ Han fallado ${failed.length}:`, ...failed.map((f) => `- ${f}`)] : []),
          "(el detalle de cada ticket se puede ver con get_issue)",
        ].join("\n");
      };

      if (issues.length < BULK_CONFIRM_THRESHOLD) return run();
      return guarded(
        server,
        {
          title: `Cambiar ${issues.length} tickets a la vez`,
          preview: fenced(`Cambios: ${summary.join("; ")}\n${issues.map(issueLine).join("\n")}`),
        },
        run,
      );
    }),
  );

  server.registerTool(
    "log_time",
    {
      title: "Imputar tiempo",
      description: "Imputa horas a un ticket (o a un proyecto). La fecha por defecto es hoy; si no se indica actividad, se usa la actividad por defecto de Redmine.",
      inputSchema: {
        issue_id: z.number().int().optional(),
        project: ref.optional().describe("Proyecto, si no se imputa a un ticket"),
        hours: z.number().positive().max(24),
        spent_on: date.optional().describe("Por defecto, hoy"),
        activity: ref.optional().describe("Nombre o id de la actividad, por ejemplo \"Development\""),
        comments: z.string().max(1024).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handle(async (a) => {
      if (!a.issue_id && a.project === undefined) return "✗ Hace falta issue_id o project";
      const projectId = a.issue_id ? (await fetchIssue(a.issue_id)).project.id : (await lookup.resolveProject(a.project!)).id;
      const entry: Record<string, unknown> = {
        hours: a.hours,
        spent_on: a.spent_on ?? today(),
        comments: a.comments,
        ...(a.issue_id ? { issue_id: a.issue_id } : { project_id: projectId }),
      };
      if (a.activity !== undefined) entry.activity_id = await lookup.resolveActivity(a.activity, projectId);
      try {
        const res = await post<{ time_entry: { id: number; activity: { name: string } } }>("time_entries.json", { time_entry: entry });
        const where = a.issue_id ? `#${a.issue_id}` : "el proyecto";
        return `✓ Imputadas ${a.hours}h a ${where} (${entry.spent_on}, ${res.time_entry.activity.name}, id de imputación ${res.time_entry.id})`;
      } catch (e) {
        if (e instanceof RedmineError && e.status === 422 && a.activity === undefined) {
          const options = (await lookup.activities(projectId)).map((x) => x.name).join(", ");
          throw new RedmineError(422, `${e.message}. Puede que haga falta indicar la actividad. Opciones: ${options}`);
        }
        throw e;
      }
    }),
  );
}
