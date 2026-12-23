// Fails if any shipped or documented text contains Chinese characters or full-width punctuation.
// Everything the server says must be in Spanish or English.
//   node scripts/check-lang.mjs
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const ROOTS = ["src", "scripts", ".github", "manifest.json", "package.json", "README.md", "CLAUDE.md"];

const files = [];
const walk = (p) => {
  if (!statSync(p, { throwIfNoEntry: false })) return;
  if (statSync(p).isDirectory()) for (const f of readdirSync(p)) walk(path.join(p, f));
  else files.push(p);
};
ROOTS.forEach(walk);

const hits = [];
for (const file of files) {
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (CJK.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
}
if (hits.length) {
  console.error(`✗ Hay texto en chino (${hits.length} líneas):\n${hits.join("\n")}`);
  process.exit(1);
}
console.log(`✓ Sin texto en chino en ${files.length} archivos`);
