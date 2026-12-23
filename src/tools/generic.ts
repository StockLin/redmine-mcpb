import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import YAML from "yaml";
import { z } from "zod";
import { confirmAction, guarded } from "../confirm.js";
import { fenced } from "../format.js";
import { apiUrl, rawRequest, RedmineError, routeOf } from "../redmine.js";
import { handle } from "./util.js";

// Decides whether a raw API call is high-impact enough to need the user's confirmation.
// It judges the URL that will actually be sent (normalized path, query string) plus
// the body, so "./", "../", encoded characters, .xml or query params cannot sneak past.
export function needsConfirm(method: string, url: URL, data?: Record<string, unknown>): string | null {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return null;
  if (m === "DELETE") return "Borrar";

  const route = routeOf(url);
  if (/^(memberships|versions|issue_categories|users|groups|roles|custom_fields|trackers|issue_statuses|enumerations)(\/|$)/.test(route)) {
    return "Cambiar la configuración del proyecto o del sistema";
  }
  if (/^projects($|\/[^/]+$|\/[^/]+\/(archive|unarchive|close|reopen|memberships|versions|issue_categories)(\/|$))/.test(route)) {
    return "Cambiar la configuración del proyecto";
  }

  // Rails merges query-string and body params, so check both.
  const keys = [...url.searchParams.keys()];
  const issue = data?.issue as Record<string, unknown> | undefined;
  if (data?.project !== undefined || keys.some((k) => k.startsWith("project["))) return "Cambiar la configuración del proyecto";
  if (/^issues\/\d+/.test(route)) {
    const moves = keys.some((k) => /^issue\[(project_id|tracker_id)\]/.test(k)) || (issue && ("project_id" in issue || "tracker_id" in issue));
    if (moves) return "Mover un ticket o cambiar su tipo";
  }
  return null;
}

export function registerGenericTools(server: McpServer) {
  server.registerTool(
    "redmine_request",
    {
      title: "Llamar a la API de Redmine",
      description:
        "Llama directamente a la API REST de Redmine para lo que no cubren las herramientas específicas (wiki, versiones, relaciones, seguidores, miembros, noticias, archivos, filtros de tickets...). " +
        "Si hay una herramienta específica, úsala antes. path es, por ejemplo, /projects/web/wiki/Home.json; data es el JSON de un POST/PUT. " +
        "Borrar y cambiar la configuración del proyecto piden antes la confirmación del usuario.",
      inputSchema: {
        path: z.string().describe("Ruta de la API terminada en .json, por ejemplo /issues/123/relations.json"),
        method: z.enum(["GET", "POST", "PUT", "DELETE"]).default("GET"),
        params: z.record(z.string(), z.unknown()).optional().describe("Parámetros de la consulta"),
        data: z.record(z.string(), z.unknown()).optional().describe("JSON de un POST / PUT"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    handle(async ({ path, method, params, data }) => {
      const run = async () => {
        const res = await rawRequest(path, { method, params, data });
        return fenced(YAML.stringify({ status: res.status, error: res.error || undefined, body: res.body }, { lineWidth: 0 }));
      };
      let url: URL;
      try {
        url = apiUrl(path, params);
      } catch (e) {
        if (e instanceof RedmineError) return `✗ ${e.message}`;
        throw e;
      }
      const reason = needsConfirm(method, url, data);
      if (!reason) return run();
      const body = data ? `\nContenido: ${JSON.stringify(data, null, 2).slice(0, 2000)}` : "";
      return guarded(server, { title: `${reason}: ${method} ${path}`, preview: `${method} ${url.pathname}${url.search}${body}` }, run);
    }),
  );

  server.registerTool(
    "confirm_action",
    {
      title: "Hacer una operación ya confirmada",
      description:
        "Hace una operación que se detuvo a la espera de confirmación. Llámala solo cuando el usuario lo haya aprobado explícitamente en la conversación; no confirmes nunca en su lugar.",
      inputSchema: { token: z.string().describe("Token que devolvió la operación detenida") },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    handle(async ({ token }) => confirmAction(token)),
  );
}
