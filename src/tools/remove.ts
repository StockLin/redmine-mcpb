import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { guarded } from "../confirm.js";
import { fenced, issueLine, timeEntryLine, type Issue, type TimeEntry } from "../format.js";
import { del, get } from "../redmine.js";
import { handle } from "./util.js";

const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };

export function registerDeleteTools(server: McpServer) {
  server.registerTool(
    "delete_issue",
    {
      title: "Borrar un ticket",
      description: "Borra un ticket. Siempre necesita la confirmación del usuario; la confirmación muestra las subtareas, imputaciones y adjuntos que se borran con él. No se puede deshacer.",
      inputSchema: { issue_id: z.number().int() },
      annotations: DESTRUCTIVE,
    },
    handle(async ({ issue_id }) => {
      const { issue } = await get<{ issue: Issue }>(`issues/${issue_id}.json`, { include: "children,attachments,relations" });
      const spent = issue.total_spent_hours ?? issue.spent_hours ?? 0;
      const impact = [
        issue.children?.length && `También se borran ${issue.children.length} subtareas: ${issue.children.map((c) => `#${c.id}`).join(", ")}`,
        spent > 0 && `También se borran ${spent} horas imputadas`,
        issue.attachments?.length && `También se borran ${issue.attachments.length} adjuntos`,
        issue.relations?.length && `Se quitan ${issue.relations.length} relaciones`,
      ].filter(Boolean);
      const preview = fenced([issueLine(issue), ...(impact.length ? impact.map((x) => `- ${x}`) : ["- Sin subtareas, imputaciones ni adjuntos"])].join("\n"));
      return guarded(server, { title: `Borrar el ticket #${issue_id}`, preview }, async () => {
        await del(`issues/${issue_id}.json`);
        return `✓ Borrado el ticket #${issue_id}`;
      });
    }),
  );

  server.registerTool(
    "delete_time_entry",
    {
      title: "Borrar una imputación de tiempo",
      description: "Borra una imputación de tiempo (el id sale de list_time_entries). Siempre necesita la confirmación del usuario.",
      inputSchema: { time_entry_id: z.number().int() },
      annotations: DESTRUCTIVE,
    },
    handle(async ({ time_entry_id }) => {
      const { time_entry } = await get<{ time_entry: TimeEntry }>(`time_entries/${time_entry_id}.json`);
      return guarded(server, { title: `Borrar la imputación ${time_entry_id}`, preview: fenced(timeEntryLine(time_entry)) }, async () => {
        await del(`time_entries/${time_entry_id}.json`);
        return `✓ Borrada la imputación ${time_entry_id}`;
      });
    }),
  );
}
