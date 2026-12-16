const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");
const { randomUUID } = require("crypto");

const ROOT = path.resolve(process.env.DATA_DIR || path.join(__dirname, "..", "data"));
const APOSTILAS = path.resolve(process.env.APOSTILAS_DIR || path.join(__dirname, "..", "apostilas"));
const EXPORTACAO = path.resolve(process.env.EXPORT_DIR || path.join(__dirname, "..", "exportacao"));

async function ensureDir(dir) { await fsp.mkdir(dir, { recursive: true }); }

async function atomicWrite(file, data) {
  await ensureDir(path.dirname(file));
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await fsp.open(temp, "w", 0o600);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await fsp.rename(temp, file);
}

async function retain(dir, retention = 10) {
  await ensureDir(dir);
  const files = (await fsp.readdir(dir)).sort().reverse();
  for (const old of files.slice(retention)) await fsp.unlink(path.join(dir, old)).catch(() => {});
}

async function copyBackup(root, id, content) {
  const dir = path.join(root, "backups", id);
  await ensureDir(dir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await atomicWrite(path.join(dir, `${stamp}.pdf`), content);
  await retain(dir, Number(process.env.BACKUP_RETENTION || 10));
}

async function notebookBackup(id, content) {
  const dir = path.join(ROOT, "cadernos-backups", id);
  await ensureDir(dir);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await atomicWrite(path.join(dir, `${stamp}.json`), content);
  await retain(dir, Number(process.env.BACKUP_RETENTION || 10));
}

function etag(content) { return `"${crypto.createHash("sha256").update(content).digest("base64url")}"`; }

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}

module.exports = { fs, ROOT, APOSTILAS, EXPORTACAO, ensureDir, atomicWrite, copyBackup, notebookBackup, etag, readJson };
