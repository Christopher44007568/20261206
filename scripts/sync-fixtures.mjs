// 从权威样例 server/samples.json 生成 web/fixtures.js（浏览器在无法连接
// Go mock server 时使用的离线内置样例）。单一数据源，禁止手工编辑产物。
// 用法：node scripts/sync-fixtures.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(root, "server", "samples.json");
const targetPath = path.join(root, "web", "fixtures.js");

const doc = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
const banner = `// 自动生成，请勿手工编辑。来源：server/samples.json（node scripts/sync-fixtures.mjs）\n`;
const body = [
  banner,
  `export const FIXTURE_VERSION = ${JSON.stringify(doc.version)};`,
  `export const FIXTURE_STATUS = ${JSON.stringify(doc.status)};`,
  `export const RULEBOOK_VERSION = ${JSON.stringify(doc.rulebookVersion)};`,
  `export const RULEBOOK = ${JSON.stringify(doc.rulebook, null, 2)};`,
  `export const FALLBACK_SAMPLES = ${JSON.stringify(doc.samples, null, 2)};`,
  "",
].join("\n");

fs.writeFileSync(targetPath, body);
console.log(`wrote ${path.relative(root, targetPath)}: ${doc.samples.length} samples, ${doc.rulebook.length} rules`);
