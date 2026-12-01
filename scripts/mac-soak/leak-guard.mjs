import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SECRET_PATTERNS = [
  { name: "google-api-key", re: /AIza[0-9A-Za-z_-]{20,}/g },
  { name: "sk-key", re: /sk-[A-Za-z0-9_-]{20,}/g },
  { name: "github-token", re: /ghp_[A-Za-z0-9]{20,}/g },
  { name: "bearer-token", re: /Bearer [A-Za-z0-9._-]{16,}/g },
  { name: "graft-mcp-token", re: /graft_mcp_[A-Za-z0-9_-]{16,}/g },
];

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".ttf",
  ".zip",
  ".gz",
  ".pdf",
  ".mov",
  ".mp4",
  ".db",
  ".sqlite",
]);

export function isBinaryFile(filePath, buffer) {
  if (BINARY_EXTENSIONS.has(extname(filePath).toLowerCase())) return true;
  const sample = buffer.subarray(0, 8192);
  return sample.includes(0);
}

function countOccurrences(text, needle) {
  let count = 0;
  let pos = 0;
  while (pos < text.length) {
    const found = text.indexOf(needle, pos);
    if (found < 0) break;
    count += 1;
    pos = found + needle.length;
  }
  return count;
}

export function scanTextForLeaks(text, literalSecrets = []) {
  const findings = [];
  for (const secret of literalSecrets) {
    if (!secret || secret.length < 4) continue;
    const count = countOccurrences(text, secret);
    if (count > 0) findings.push({ pattern: "literal-secret", count });
  }
  for (const { name, re } of SECRET_PATTERNS) {
    const matches = text.match(new RegExp(re.source, "g"));
    if (matches && matches.length > 0) findings.push({ pattern: name, count: matches.length });
  }
  return findings;
}

export function redactText(text, literalSecrets = []) {
  let out = text;
  for (const secret of literalSecrets) {
    if (secret && secret.length >= 4) out = out.replaceAll(secret, "[REDACTED:literal-secret]");
  }
  for (const { name, re } of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, "g"), `[REDACTED:${name}]`);
  }
  return out;
}

async function collectFiles(dir, files = []) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await collectFiles(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

async function inspectOneFile(file, rootDir, literalSecrets, redact) {
  const info = await stat(file).catch(() => null);
  if (!info || info.size === 0) return { skippedBinary: false, findings: [] };
  const buf = await readFile(file);
  if (isBinaryFile(file, buf)) return { skippedBinary: true, findings: [] };
  const text = buf.toString("utf8");
  const hits = scanTextForLeaks(text, literalSecrets);
  if (hits.length === 0) return { skippedBinary: false, findings: [] };
  if (redact) await writeFile(file, redactText(text, literalSecrets), "utf8");
  const rel = relative(rootDir, file);
  return {
    skippedBinary: false,
    findings: hits.map((hit) => ({ file: rel, pattern: hit.pattern, count: hit.count })),
  };
}

export async function scanDirectory(dir, options = {}) {
  const rootDir = resolve(dir);
  const literalSecrets = (options.literalSecrets ?? []).filter(Boolean);
  const redact = options.redact === true;
  const files = await collectFiles(rootDir);
  let scannedFiles = 0;
  let skippedBinary = 0;
  const findings = [];
  for (const file of files) {
    const res = await inspectOneFile(file, rootDir, literalSecrets, redact);
    if (res.skippedBinary) skippedBinary += 1;
    else scannedFiles += 1;
    findings.push(...res.findings);
  }
  return { ok: findings.length === 0, scannedFiles, skippedBinary, redacted: redact, findings };
}

function parseCliArgs(argv) {
  const out = { dir: "", redact: false, failOnLeak: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dir" && argv[i + 1]) out.dir = argv[++i];
    else if (argv[i] === "--redact") out.redact = true;
    else if (argv[i] === "--fail-on-leak") out.failOnLeak = true;
  }
  return out;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.dir) {
    process.stderr.write("Usage: leak-guard.mjs --dir <path> [--redact] [--fail-on-leak]\n");
    process.exit(2);
  }
  const literalSecrets = [process.env.GEMINI_API_KEY, process.env.OPENCODE_API_KEY].filter(Boolean);
  const report = await scanDirectory(opts.dir, { literalSecrets, redact: opts.redact });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (opts.failOnLeak && !report.ok) process.exit(1);
}
