// Release a new version: npm run release <version> [-- --dry-run]
// Bumps the version, checks that it builds, then commits, tags and pushes.
// GitHub Actions picks up the tag and publishes redmine.mcpb to Releases.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const next = args.find((a) => !a.startsWith("--"))?.replace(/^v/, "");

const run = (cmd) => execSync(cmd, { stdio: "inherit" });
const out = (cmd) => execSync(cmd, { encoding: "utf8" }).trim();
const fail = (msg) => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + "\n");

// --- Checks -----------------------------------------------------------------

const current = readJson("manifest.json").version;
if (!next) fail(`Indica la nueva versión, por ejemplo: npm run release 1.1.1 (ahora es ${current})`);
if (!/^\d+\.\d+\.\d+$/.test(next)) fail(`La versión tiene que ser X.Y.Z; se ha recibido ${next}`);

const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
if (cmp(next, current) <= 0) fail(`La nueva versión ${next} tiene que ser mayor que la actual ${current}`);

if (out("git branch --show-current") !== "main") fail("Publica desde la rama main");
if (out("git status --porcelain")) fail("Hay cambios sin commit: haz commit o descártalos antes");

run("git fetch --quiet origin main --tags");
if (out("git rev-list --count HEAD..origin/main") !== "0") fail("La copia local va por detrás de origin/main: haz git pull antes");
if (out(`git tag --list v${next}`)) fail(`La etiqueta v${next} ya existe`);

// --- Bump & verify ----------------------------------------------------------

console.log(`\n▶ ${current} → ${next}${dryRun ? " (dry run: sin commit ni push)" : ""}\n`);

const files = ["manifest.json", "package.json", "package-lock.json"];
const originals = Object.fromEntries(files.map((f) => [f, readFileSync(f, "utf8")]));

for (const file of ["manifest.json", "package.json"]) {
  const data = readJson(file);
  data.version = next;
  writeJson(file, data);
}
const lock = readJson("package-lock.json");
lock.version = next;
if (lock.packages?.[""]) lock.packages[""].version = next;
writeJson("package-lock.json", lock);

try {
  run("npm run typecheck");
  run("npm run pack");
} catch {
  for (const [f, content] of Object.entries(originals)) writeFileSync(f, content);
  fail("Han fallado las comprobaciones o el empaquetado; se ha restaurado la versión");
}

if (dryRun) {
  for (const [f, content] of Object.entries(originals)) writeFileSync(f, content);
  console.log(`\n✓ Dry run correcto; se ha restaurado la versión. Paquete local: redmine.mcpb (v${next})`);
  process.exit(0);
}

// --- Publish ----------------------------------------------------------------

run(`git add ${files.join(" ")}`);
run(`git commit -q -m "chore: publica v${next}"`);
run(`git tag v${next}`);
run(`git push -q origin main v${next}`);

// owner/repo from the origin remote; works with SSH host aliases like git@github.com-personal:owner/repo.git
const repo = out("git remote get-url origin").match(/[:/]([^/:]+\/[^/]+?)(\.git)?$/)?.[1] ?? "<owner>/<repo>";
console.log(`
✓ Enviada v${next}; GitHub Actions tarda unos 30 segundos en empaquetarla
  Progreso: https://github.com/${repo}/actions
  Descarga: https://github.com/${repo}/releases/latest/download/redmine.mcpb`);
