// Stops destructive or high-impact changes until the user approves them.
//
// 1. If Claude Desktop supports MCP elicitation, the server asks the user
//    directly in a dialog. The model cannot answer it on the user's behalf.
// 2. Otherwise the action is parked behind a one-time token. The model gets a
//    preview and must bring the token back via confirm_action after the user
//    agrees in chat. Tokens expire after 5 minutes and work once.
import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ElicitResultSchema } from "@modelcontextprotocol/sdk/types.js";

const TOKEN_TTL = 5 * 60_000;
const ELICIT_TIMEOUT = 5 * 60_000;

type Pending = { title: string; run: () => Promise<string>; expires: number };
const pending = new Map<string, Pending>();

export type Gate = { title: string; preview: string };

function prune() {
  const now = Date.now();
  for (const [token, p] of pending) if (p.expires < now) pending.delete(token);
}

async function askUser(server: McpServer, gate: Gate): Promise<"accept" | "decline" | "unsupported"> {
  if (!server.server.getClientCapabilities()?.elicitation) return "unsupported";
  try {
    const result = await server.server.request(
      {
        method: "elicitation/create",
        params: {
          message: `⚠️ ${gate.title}\n\n${gate.preview}\n\n¿Seguro que quieres hacerlo? Puede que no se pueda deshacer.`,
          requestedSchema: {
            type: "object",
            properties: {
              confirm: { type: "boolean", title: "Sí, quiero hacerlo", default: false },
            },
            required: ["confirm"],
          },
        },
      },
      ElicitResultSchema,
      { timeout: ELICIT_TIMEOUT },
    );
    return result.action === "accept" && result.content?.confirm === true ? "accept" : "decline";
  } catch (e) {
    console.error(`[redmine] elicitation failed, falling back to token: ${e}`);
    return "unsupported";
  }
}

// Runs `run` only after the user approves. Returns the text for the tool result.
export async function guarded(server: McpServer, gate: Gate, run: () => Promise<string>): Promise<string> {
  const answer = await askUser(server, gate);
  if (answer === "accept") return run();
  if (answer === "decline") return `✗ El usuario no lo ha aprobado. No se ha hecho: ${gate.title}`;

  prune();
  const token = randomBytes(4).toString("hex");
  pending.set(token, { title: gate.title, run, expires: Date.now() + TOKEN_TTL });
  return [
    `⏸ Pendiente de confirmar: ${gate.title}`,
    "",
    gate.preview,
    "",
    "Esta operación necesita la confirmación del usuario. Explícale todo lo anterior y pregúntale claramente si quiere hacerlo.",
    `Solo cuando el usuario lo apruebe explícitamente en la conversación puedes llamar a confirm_action con el token ${token} (válido 5 minutos y un solo uso).`,
    "No confirmes nunca en su lugar. Si lo rechaza o no responde, no lo llames.",
  ].join("\n");
}

export async function confirmAction(token: string): Promise<string> {
  prune();
  const p = pending.get(token.trim());
  if (!p) return "✗ El token no es válido o ha caducado (5 minutos). Vuelve a pedir la operación";
  pending.delete(token.trim());
  return p.run();
}
