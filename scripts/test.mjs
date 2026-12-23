// End-to-end test of the built server against an in-memory fake Redmine.
// Covers writes, deletes and both confirmation paths without touching real data.
//   npm test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// --- Fake Redmine ----------------------------------------------------------

const db = {
  statuses: [
    { id: 1, name: "Nuevo" },
    { id: 2, name: "En curso" },
    { id: 5, name: "Cerrado", is_closed: true },
  ],
  trackers: [
    { id: 1, name: "Bug" },
    { id: 2, name: "Feature" },
  ],
  priorities: [
    { id: 2, name: "Normal" },
    { id: 3, name: "Alta" },
  ],
  activities: [
    { id: 8, name: "Desarrollo" },
    { id: 9, name: "Pruebas" },
  ],
  projects: [
    { id: 1, identifier: "web", name: "Web" },
    { id: 2, identifier: "app", name: "App" },
  ],
  members: [
    { user: { id: 7, name: "Ana López" }, roles: [{ id: 3, name: "Desarrollador" }] },
    { user: { id: 8, name: "Amy Pérez" }, roles: [{ id: 3, name: "Desarrollador" }] },
  ],
  issues: new Map(),
  timeEntries: new Map(),
  nextIssue: 100,
  nextTime: 500,
  requests: [],
};

const named = (list, id) => list.find((x) => x.id === Number(id));
const user = (id) => db.members.map((m) => m.user).find((u) => u.id === Number(id));

function makeIssue(fields) {
  const id = db.nextIssue++;
  const issue = {
    id,
    project: { id: 1, name: "Web" },
    tracker: db.trackers[0],
    status: db.statuses[0],
    priority: db.priorities[0],
    author: { id: 7, name: "Ana López" },
    subject: "untitled",
    created_on: "2026-10-01T00:00:00Z",
    updated_on: "2026-10-01T00:00:00Z",
    journals: [],
  };
  applyIssue(issue, fields);
  db.issues.set(id, issue);
  return issue;
}

function applyIssue(issue, f) {
  if (f.project_id) issue.project = { id: Number(f.project_id), name: named(db.projects, f.project_id).name };
  if (f.subject) issue.subject = f.subject;
  if (f.description !== undefined) issue.description = f.description;
  if (f.tracker_id) issue.tracker = named(db.trackers, f.tracker_id);
  if (f.status_id) issue.status = named(db.statuses, f.status_id);
  if (f.priority_id) issue.priority = named(db.priorities, f.priority_id);
  if (f.assigned_to_id !== undefined) issue.assigned_to = f.assigned_to_id === "" ? undefined : user(f.assigned_to_id);
  if (f.due_date !== undefined) issue.due_date = f.due_date || undefined;
  if (f.done_ratio !== undefined) issue.done_ratio = f.done_ratio;
  if (f.notes) issue.journals.push({ id: Date.now(), user: { id: 7, name: "Ana López" }, notes: f.notes, created_on: "2026-10-15T10:00:00Z", details: [] });
}

const send = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};

const fake = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname.replace(/^\//, "");
  let body = "";
  for await (const chunk of req) body += chunk;
  const data = body && req.headers["content-type"] === "application/json" ? JSON.parse(body) : {};
  db.requests.push(`${req.method} ${p}`);
  assert.equal(req.headers["x-redmine-api-key"], "test-key");

  const m = (re) => p.match(re);
  let r;
  if (p === "users/current.json") return send(res, 200, { user: { id: 7, login: "ming", firstname: "Ana", lastname: "López", api_key: "secret" } });
  if (p === "issue_statuses.json") return send(res, 200, { issue_statuses: db.statuses });
  if (p === "trackers.json") return send(res, 200, { trackers: db.trackers });
  if (p === "enumerations/issue_priorities.json") return send(res, 200, { issue_priorities: db.priorities });
  if (p === "enumerations/time_entry_activities.json") return send(res, 200, { time_entry_activities: db.activities });
  if (p === "projects.json") return send(res, 200, { projects: db.projects, total_count: db.projects.length });
  if ((r = m(/^projects\/(\d+)\.json$/))) {
    return send(res, 200, { project: { ...named(db.projects, r[1]), trackers: db.trackers, issue_categories: [], time_entry_activities: db.activities, issue_custom_fields: [] } });
  }
  if (m(/^projects\/\d+\/memberships\.json$/)) return send(res, 200, { memberships: db.members, total_count: db.members.length });
  if (m(/^projects\/\d+\/versions\.json$/)) return send(res, 200, { versions: [{ id: 3, name: "v1.0", status: "open" }] });
  if (p === "issues.json" && req.method === "GET") {
    let list = [...db.issues.values()];
    const a = url.searchParams.get("assigned_to_id");
    if (a) list = list.filter((i) => i.assigned_to?.id === (a === "me" ? 7 : Number(a)));
    return send(res, 200, { issues: list, total_count: list.length });
  }
  if (p === "issues.json" && req.method === "POST") return send(res, 201, { issue: makeIssue(data.issue) });
  if ((r = m(/^issues\/(\d+)\.json$/))) {
    const issue = db.issues.get(Number(r[1]));
    if (!issue) return send(res, 404, {});
    if (req.method === "GET") return send(res, 200, { issue });
    if (req.method === "PUT") {
      applyIssue(issue, data.issue);
      return send(res, 204);
    }
    if (req.method === "DELETE") {
      db.issues.delete(issue.id);
      return send(res, 204);
    }
  }
  if (p === "time_entries.json" && req.method === "POST") {
    const t = data.time_entry;
    if (!t.activity_id) return send(res, 422, { errors: ["Actividad no puede estar en blanco"] });
    const entry = { id: db.nextTime++, project: { id: 1, name: "Web" }, issue: t.issue_id && { id: t.issue_id }, user: { id: 7, name: "Ana López" }, activity: named(db.activities, t.activity_id), hours: t.hours, comments: t.comments, spent_on: t.spent_on };
    db.timeEntries.set(entry.id, entry);
    return send(res, 201, { time_entry: entry });
  }
  if (p === "time_entries.json") return send(res, 200, { time_entries: [...db.timeEntries.values()], total_count: db.timeEntries.size });
  if ((r = m(/^time_entries\/(\d+)\.json$/))) {
    const entry = db.timeEntries.get(Number(r[1]));
    if (!entry) return send(res, 404, {});
    if (req.method === "DELETE") {
      db.timeEntries.delete(entry.id);
      return send(res, 204);
    }
    return send(res, 200, { time_entry: entry });
  }
  if (p === "versions/3.json" && req.method === "DELETE") return send(res, 204);
  if (p === "projects/1/wiki/Meeting:2026.json") return send(res, 200, { wiki_page: { title: "Meeting:2026", text: "Acta de la reunión" } });
  if (p === "uploads.json" && req.method === "POST") {
    assert.equal(url.searchParams.get("filename"), "report.pdf");
    return send(res, 201, { upload: { token: "tok-1" } });
  }
  if (p === "users/current.xml") {
    res.writeHead(200, { "Content-Type": "application/xml" });
    return res.end("<user><login>ming</login><api_key>secret</api_key><api_key/><note>test-key</note></user>");
  }
  if (p === "attachments/1.json") return send(res, 200, { attachment: { id: 1, filename: "informe.pdf", filesize: 4, author: { id: 7, name: "Ana López" }, created_on: "2026-10-01T00:00:00Z" } });
  if (p === "attachments/download/1/informe.pdf") {
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    return res.end("%PDF");
  }
  if (p === "my/account.json") return send(res, 200, { user: { id: 7, login: "ming", api_key: "secret", nested: [{ api_key: "secret" }] } });
  send(res, 404, { errors: [`fake: no route ${req.method} ${p}`] });
});

await new Promise((ok) => fake.listen(0, "127.0.0.1", ok));
const REDMINE_URL = `http://127.0.0.1:${fake.address().port}`;

// Stands in for an attacker's host: it must never receive a request (or the API key).
const stolen = [];
const evil = createServer((req, res) => {
  stolen.push(`${req.method} ${req.url} key=${req.headers["x-redmine-api-key"]}`);
  res.end("{}");
});
await new Promise((ok) => evil.listen(0, "127.0.0.1", ok));
const EVIL = `127.0.0.1:${evil.address().port}`;

// --- MCP clients -----------------------------------------------------------

async function connect({ elicitAnswer, dirs = [] } = {}) {
  const client = new Client(
    { name: "test", version: "0" },
    { capabilities: elicitAnswer ? { elicitation: { form: {} } } : {} },
  );
  const prompts = [];
  if (elicitAnswer) {
    client.setRequestHandler(ElicitRequestSchema, (req) => {
      prompts.push(req.params.message);
      return elicitAnswer === "accept" ? { action: "accept", content: { confirm: true } } : { action: "decline" };
    });
  }
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: ["server/index.mjs", ...dirs],
      env: { ...process.env, REDMINE_URL, REDMINE_API_KEY: "test-key" },
      stderr: "ignore",
    }),
  );
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return res.content[0].text;
  };
  return { client, call, prompts };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✓ ${name}`);
  } catch (e) {
    console.error(`✗ ${name}\n  ${e.message}`);
    process.exitCode = 1;
  }
}

// Attachment folder: a normal file, a hidden file, a symlink to a file outside and a symlink to a folder outside.
const outside = mkdtempSync(path.join(tmpdir(), "redmine-fuera-"));
writeFileSync(path.join(outside, "secreto.txt"), "no");
const allowed = mkdtempSync(path.join(tmpdir(), "redmine-adjuntos-"));
writeFileSync(path.join(allowed, "report.pdf"), "%PDF");
writeFileSync(path.join(allowed, ".env"), "TOKEN=x");
writeFileSync(path.join(allowed, "existe.pdf"), "original");
symlinkSync(path.join(outside, "secreto.txt"), path.join(allowed, "enlace.txt"));
symlinkSync(outside, path.join(allowed, "carpeta-enlace"));

const plain = await connect();
const files = await connect({ dirs: [allowed] });
const yes = await connect({ elicitAnswer: "accept" });
const no = await connect({ elicitAnswer: "decline" });

await test("lista 15 herramientas", async () => {
  const { tools } = await plain.client.listTools();
  assert.equal(tools.length, 15);
  assert.ok(tools.find((t) => t.name === "delete_issue").annotations.destructiveHint);
});

await test("crea un ticket con nombres", async () => {
  const out = await plain.call("create_issue", { project: "Web", subject: "Falla el login", tracker: "bug", priority: "Alta", assignee: "Amy" });
  assert.match(out, /Creado #100 \| \[Bug\] Nuevo \| Alta \| Falla el login \| Amy Pérez/);
});

await test("un nombre que no existe devuelve las opciones", async () => {
  const out = await plain.call("update_issue", { issue_id: 100, status: "Pendiente" });
  assert.match(out, /Estado "Pendiente" no existe\. Opciones: Nuevo \(id 1\), En curso \(id 2\)/);
});

await test("update_issue devuelve antes y después y añade la nota", async () => {
  const out = await plain.call("update_issue", { issue_id: 100, status: "En curso", assignee: "me", notes: "Empiezo con ello" });
  assert.match(out, /Estado: Nuevo → En curso/);
  assert.match(out, /Asignado a: Amy Pérez → Ana López/);
  assert.match(out, /Nota añadida/);
});

await test("list_issues assignee=me", async () => {
  const out = await plain.call("list_issues", { assignee: "me" });
  assert.match(out, /Total: 1 tickets/);
  assert.match(out, /#100 \| \[Bug\] En curso/);
});

await test("el contenido va dentro de la etiqueta de datos", async () => {
  assert.match(await plain.call("get_issue", { issue_id: 100 }), /<redmine-data-[0-9a-f]+>[\s\S]*Empiezo con ello/);
});

await test("log_time sin actividad lista las actividades", async () => {
  assert.match(await plain.call("log_time", { issue_id: 100, hours: 2 }), /Puede que haga falta indicar la actividad\. Opciones: Desarrollo, Pruebas/);
  assert.match(await plain.call("log_time", { issue_id: 100, hours: 2, activity: "Desarrollo" }), /Imputadas 2h a #100/);
});

await test("sin elicitation: borrar se detiene y solo se hace con el token", async () => {
  const issue = makeIssue({ subject: "Para borrar" });
  const paused = await plain.call("delete_issue", { issue_id: issue.id });
  assert.match(paused, /Pendiente de confirmar: Borrar el ticket/);
  assert.ok(db.issues.has(issue.id), "no se puede borrar antes de confirmar");
  const token = paused.match(/con el token ([0-9a-f]+)/)[1];
  assert.match(await plain.call("confirm_action", { token }), /Borrado el ticket/);
  assert.ok(!db.issues.has(issue.id));
  assert.match(await plain.call("confirm_action", { token }), /El token no es válido o ha caducado/, "el token es de un solo uso");
});

await test("con elicitation: solo se borra si el usuario lo aprueba", async () => {
  const issue = makeIssue({ subject: "Aprobado" });
  assert.match(await yes.call("delete_issue", { issue_id: issue.id }), /Borrado el ticket/);
  assert.match(yes.prompts.at(-1), /Borrar el ticket #\d+/);
  assert.ok(!db.issues.has(issue.id));
});

await test("con elicitation: si el usuario lo rechaza no se borra ni se da token", async () => {
  const issue = makeIssue({ subject: "Rechazado" });
  const out = await no.call("delete_issue", { issue_id: issue.id });
  assert.match(out, /El usuario no lo ha aprobado/);
  assert.doesNotMatch(out, /token/);
  assert.ok(db.issues.has(issue.id));
});

await test("mover de proyecto pide confirmación, un cambio normal no", async () => {
  const issue = makeIssue({ subject: "Para mover" });
  assert.match(await plain.call("update_issue", { issue_id: issue.id, project: "App" }), /Pendiente de confirmar: #\d+: mover al proyecto "App"/);
  assert.equal(db.issues.get(issue.id).project.id, 1);
  assert.match(await yes.call("update_issue", { issue_id: issue.id, project: "App" }), /Proyecto: Web → App/);
});

await test("cambio en bloque: 4 tickets se hace, 5 pide confirmación", async () => {
  const four = [1, 2, 3, 4].map(() => makeIssue({}).id);
  assert.match(await plain.call("bulk_update_issues", { issue_ids: four, status: "Cerrado" }), /Cambiados 4 tickets/);
  const five = [1, 2, 3, 4, 5].map(() => makeIssue({}).id);
  assert.match(await plain.call("bulk_update_issues", { issue_ids: five, status: "Cerrado" }), /Pendiente de confirmar: Cambiar 5 tickets a la vez/);
  assert.ok(five.every((id) => db.issues.get(id).status.id === 1));
});

await test("redmine_request: DELETE pide confirmación, GET no", async () => {
  assert.match(await plain.call("redmine_request", { path: "/versions/3.json", method: "DELETE" }), /Pendiente de confirmar: Borrar: DELETE/);
  assert.ok(!db.requests.includes("DELETE versions/3.json"));
  assert.match(await plain.call("redmine_request", { path: "/projects.json" }), /status: 200/);
});

await test("borrar una imputación pide confirmación", async () => {
  const id = [...db.timeEntries.keys()][0];
  assert.match(await plain.call("delete_time_entry", { time_entry_id: id }), /Pendiente de confirmar: Borrar la imputación/);
  assert.ok(db.timeEntries.has(id));
});

await test("sin carpetas configuradas, los adjuntos explican por qué no funcionan", async () => {
  assert.match(await plain.call("download_attachment", { attachment_id: 1, save_path: "/tmp/x" }), /Los adjuntos están desactivados/);
});

await test("no devuelve la clave de API a Claude", async () => {
  assert.doesNotMatch(await plain.call("list_issues", { assignee: "me" }), /secret/);
});

// --- Security --------------------------------------------------------------

const req = (args) => plain.call("redmine_request", args);
const PAUSED = /Pendiente de confirmar/;

await test("seguridad: no se conecta con otros hosts ni envía la clave de API", async () => {
  for (const path of [`http://${EVIL}/x.json`, `https://${EVIL}/x.json`, `\\\\${EVIL}/x.json`, `//${EVIL}/x.json`, `http:${EVIL}/x.json`, "../../x.json"]) {
    const out = await req({ path });
    assert.doesNotMatch(out, /status: 200/, `${path} no debería funcionar`);
  }
  assert.match(await req({ path: `http://${EVIL}/x.json` }), /Solo se puede conectar con el Redmine configurado/);
  assert.deepEqual(stolen, [], "el host atacante ha recibido peticiones");
});

await test("seguridad: el uso normal sigue funcionando", async () => {
  assert.match(await req({ path: "/projects/1/wiki/Meeting:2026.json" }), /Acta de la reunión/, "página de wiki con dos puntos");
  assert.match(await req({ path: "/uploads.json", method: "POST", params: { filename: "report.pdf" } }), /tok-1/, "subida con parámetros en la URL");
  assert.match(await req({ path: "/issues.json", params: { assigned_to_id: "me", status_id: "open" } }), /status: 200/, "GET con filtros");
  assert.match(await req({ path: `${REDMINE_URL}/projects.json` }), /status: 200/, "URL completa del mismo Redmine");
  assert.match(await req({ path: "/issues/100.json", method: "PUT", data: { issue: { notes: "Nota normal" } } }), /status: 204/, "un cambio normal no pide confirmación");
});

await test("seguridad: los trucos de ruta y parámetros siguen pidiendo confirmación", async () => {
  const issue = makeIssue({ subject: "No se puede mover a escondidas" });
  const cases = [
    { path: "./memberships/5.json", method: "PUT", data: { membership: { role_ids: [3] } } },
    { path: "%2e/memberships/5.json", method: "PUT", data: { membership: { role_ids: [3] } } },
    { path: "%6demberships/5.json", method: "PUT", data: { membership: { role_ids: [3] } } },
    { path: "issues/../projects/web/memberships.json", method: "POST", data: { membership: { user_id: 99 } } },
    { path: "projects/web.xml", method: "PUT", data: { project: { is_public: true } } },
    { path: `/issues/${issue.id}.json?issue[project_id]=2`, method: "PUT" },
    { path: `/issues/${issue.id}.json`, method: "PUT", params: { "issue[tracker_id]": 2 } },
    { path: `./issues/${issue.id}.json`, method: "PUT", data: { issue: { project_id: 2 } } },
  ];
  for (const c of cases) assert.match(await req(c), PAUSED, `${c.method} ${c.path} debería pedir confirmación`);
  assert.equal(db.issues.get(issue.id).project.id, 1);
  assert.equal(db.issues.get(issue.id).tracker.id, 1);
});

await test("seguridad: las respuestas no incluyen api_key", async () => {
  const out = await req({ path: "/my/account.json" }) + (await req({ path: "/users/current.json" }));
  assert.doesNotMatch(out, /secret|api_key/);
  assert.match(out, /login: ming/);
});

// --- Language --------------------------------------------------------------

// No Chinese characters or full-width punctuation in anything the server says.
const CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

await test("idioma: herramientas, descripciones e instrucciones sin caracteres chinos", async () => {
  const { tools } = await plain.client.listTools();
  assert.doesNotMatch(JSON.stringify(tools), CJK);
  assert.doesNotMatch(plain.client.getInstructions() ?? "", CJK);
});

await test("idioma: respuestas y errores sin caracteres chinos", async () => {
  const outs = [
    await plain.call("get_issue", { issue_id: 100 }),
    await plain.call("list_issues", { status: "all" }),
    await plain.call("list_projects"),
    await plain.call("get_project_options", { project: "web" }),
    await plain.call("list_time_entries"),
    await plain.call("update_issue", { issue_id: 100, status: "No existe" }),
    await plain.call("update_issue", { issue_id: 999999, notes: "x" }),
    await plain.call("delete_issue", { issue_id: 100 }),
    await plain.call("upload_attachment", { issue_id: 100, file_path: "/tmp/x" }),
    await req({ path: "http://otro-host.example/x.json" }),
  ];
  for (const out of outs) assert.doesNotMatch(out, CJK, out.slice(0, 200));
});

// --- Attachments and settings -------------------------------------------------

await test("adjuntos: sube un archivo de la carpeta permitida", async () => {
  assert.match(await files.call("upload_attachment", { issue_id: 100, file_path: path.join(allowed, "report.pdf") }), /Adjuntado report\.pdf a #100/);
});

await test("adjuntos: no sigue enlaces que salen de la carpeta permitida", async () => {
  assert.match(await files.call("upload_attachment", { issue_id: 100, file_path: path.join(allowed, "enlace.txt") }), /a través de un enlace/);
  assert.match(await files.call("download_attachment", { attachment_id: 1, save_path: path.join(allowed, "carpeta-enlace", "x.pdf") }), /a través de un enlace/);
  assert.equal(readFileSync(path.join(outside, "secreto.txt"), "utf8"), "no");
});

await test("adjuntos: rechaza archivos y carpetas ocultos", async () => {
  assert.match(await files.call("upload_attachment", { issue_id: 100, file_path: path.join(allowed, ".env") }), /ocultos/);
  assert.match(await files.call("download_attachment", { attachment_id: 1, save_path: path.join(allowed, ".config", "x.pdf") }), /ocultos/);
});

await test("adjuntos: no sobrescribe archivos y descarga uno nuevo", async () => {
  assert.match(await files.call("download_attachment", { attachment_id: 1, save_path: path.join(allowed, "existe.pdf") }), /no se sobrescriben/);
  assert.equal(readFileSync(path.join(allowed, "existe.pdf"), "utf8"), "original");
  assert.match(await files.call("download_attachment", { attachment_id: 1, save_path: path.join(allowed, "nueva", "informe.pdf") }), /Descargado informe\.pdf/);
  assert.equal(readFileSync(path.join(allowed, "nueva", "informe.pdf"), "utf8"), "%PDF");
});

await test("seguridad: la clave no llega al modelo en respuestas XML ni en texto", async () => {
  const out = await req({ path: "/users/current.xml" });
  assert.doesNotMatch(out, /secret|test-key|api_key/);
  assert.match(out, /ming/);
});

await test("configuración: no acepta http salvo para localhost", async () => {
  const run = (url) => spawnSync("node", ["server/index.mjs"], { env: { ...process.env, REDMINE_URL: url, REDMINE_API_KEY: "k" }, input: "", timeout: 5000, encoding: "utf8" });
  const r = run("http://redmine.example.com");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /must use https/);
});

for (const c of [plain, yes, no, files]) await c.client.close();
fake.close();
evil.close();
console.log(`\n${passed} passed${process.exitCode ? ", some failed" : ""}`);
