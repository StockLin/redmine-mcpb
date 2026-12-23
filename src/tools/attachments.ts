import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ALLOWED_DIRECTORIES, expandHome } from "../config.js";
import { kb, type Attachment } from "../format.js";
import { download, get, put, upload } from "../redmine.js";
import { handle, UserError } from "./util.js";

// Attachments may only be read from / written to folders the user picked in the extension settings.
async function allowedPath(filePath: string, mustExist: boolean): Promise<string> {
  if (!ALLOWED_DIRECTORIES.length) {
    throw new UserError("Los adjuntos están desactivados: en Claude Desktop → Ajustes → Extensiones → Redmine, elige las carpetas permitidas");
  }
  const resolved = path.resolve(expandHome(filePath));
  const inside = ALLOWED_DIRECTORIES.some((dir) => {
    const rel = path.relative(dir, resolved);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
  if (!inside) throw new UserError(`La ruta no está en una carpeta permitida: ${filePath} (permitidas: ${ALLOWED_DIRECTORIES.join(", ")})`);
  const info = await stat(resolved).catch(() => null);
  if (mustExist && !info?.isFile()) throw new UserError(`No se encuentra el archivo: ${resolved}`);
  if (!mustExist && info?.isDirectory()) throw new UserError(`Hace falta el nombre de archivo completo, no una carpeta: ${resolved}`);
  return resolved;
}

export function registerAttachmentTools(server: McpServer) {
  server.registerTool(
    "upload_attachment",
    {
      title: "Adjuntar un archivo a un ticket",
      description: "Adjunta un archivo del ordenador a un ticket y, si se quiere, añade una nota. El archivo tiene que estar en una carpeta permitida por el usuario.",
      inputSchema: {
        issue_id: z.number().int(),
        file_path: z.string().describe("Ruta completa del archivo"),
        description: z.string().optional().describe("Descripción del adjunto"),
        notes: z.string().optional().describe("Nota que se añade a la vez"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handle(async (a) => {
      const file = await allowedPath(a.file_path, true);
      const filename = path.basename(file);
      const token = await upload(new Uint8Array(await readFile(file)), filename);
      await put(`issues/${a.issue_id}.json`, {
        issue: { uploads: [{ token, filename, description: a.description }], ...(a.notes ? { notes: a.notes } : {}) },
      });
      return `✓ Adjuntado ${filename} a #${a.issue_id}`;
    }),
  );

  server.registerTool(
    "download_attachment",
    {
      title: "Descargar un adjunto",
      description: "Descarga un adjunto al ordenador (el id sale de get_issue). La ruta de destino tiene que incluir el nombre del archivo y estar en una carpeta permitida por el usuario.",
      inputSchema: {
        attachment_id: z.number().int(),
        save_path: z.string().describe("Ruta completa de destino, con el nombre del archivo"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handle(async (a) => {
      const target = await allowedPath(a.save_path, false);
      const { attachment } = await get<{ attachment: Attachment }>(`attachments/${a.attachment_id}.json`);
      const content = await download(`attachments/download/${a.attachment_id}/${encodeURIComponent(attachment.filename)}`);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
      return `✓ Descargado ${attachment.filename} (${kb(content.byteLength)}) en ${target}`;
    }),
  );
}
