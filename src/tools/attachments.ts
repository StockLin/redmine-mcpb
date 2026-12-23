import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ALLOWED_DIRECTORIES, expandHome } from "../config.js";
import { kb, type Attachment } from "../format.js";
import { download, get, put, upload } from "../redmine.js";
import { handle, UserError } from "./util.js";

const inside = (dir: string, p: string) => {
  const rel = path.relative(dir, p);
  return rel === "" || (rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel));
};

// The allowed folders with symlinks resolved; folders that do not exist are skipped.
async function realAllowed(): Promise<string[]> {
  const out: string[] = [];
  for (const dir of ALLOWED_DIRECTORIES) out.push(await realpath(dir).catch(() => dir));
  return out;
}

// The deepest part of `p` that exists, with symlinks resolved.
async function realExisting(p: string): Promise<string> {
  let cur = p;
  for (;;) {
    const real = await realpath(cur).catch(() => null);
    if (real) return path.join(real, path.relative(cur, p));
    const up = path.dirname(cur);
    if (up === cur) return p;
    cur = up;
  }
}

// Attachments may only be read from / written to folders the user picked in the extension settings.
// Symlinks are resolved before checking, hidden files and folders are refused, and nothing is overwritten.
async function allowedPath(filePath: string, mustExist: boolean): Promise<string> {
  if (!ALLOWED_DIRECTORIES.length) {
    throw new UserError("Los adjuntos están desactivados: en Claude Desktop → Ajustes → Extensiones → Redmine, elige las carpetas permitidas");
  }
  const resolved = path.resolve(expandHome(filePath));
  const dir = ALLOWED_DIRECTORIES.find((d) => inside(d, resolved));
  if (!dir) throw new UserError(`La ruta no está en una carpeta permitida: ${filePath} (permitidas: ${ALLOWED_DIRECTORIES.join(", ")})`);
  if (path.relative(dir, resolved).split(path.sep).some((part) => part.startsWith("."))) {
    throw new UserError(`No se permiten archivos ni carpetas ocultos: ${resolved}`);
  }
  const real = await realExisting(resolved);
  if (!(await realAllowed()).some((d) => inside(d, real))) {
    throw new UserError(`La ruta sale de las carpetas permitidas a través de un enlace: ${resolved}`);
  }
  const info = await stat(resolved).catch(() => null);
  if (mustExist && !info?.isFile()) throw new UserError(`No se encuentra el archivo: ${resolved}`);
  if (!mustExist && info) throw new UserError(`Ya existe ${resolved}: elige otro nombre, no se sobrescriben archivos`);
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
      description: "Descarga un adjunto al ordenador (el id sale de get_issue). La ruta de destino tiene que incluir el nombre del archivo, estar en una carpeta permitida por el usuario y no existir todavía.",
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
      // Check again once the folders exist, then create the file without following a symlink or overwriting.
      await allowedPath(target, false);
      await writeFile(target, content, { flag: "wx" });
      return `✓ Descargado ${attachment.filename} (${kb(content.byteLength)}) en ${target}`;
    }),
  );
}
