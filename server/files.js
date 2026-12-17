const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { randomUUID } = require("crypto");
const { ROOT, APOSTILAS, ensureDir, atomicWrite, etag, readJson } = require("./storage");
const { listNotebooks } = require("./notebooks");

const registryFile = path.join(ROOT, "registro.json");

async function walk(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".pdf")) files.push(full);
  }
  return files;
}

async function realInside(real) {
  const base = await fsp.realpath(APOSTILAS).catch(() => null);
  return !!base && (real === base || real.startsWith(`${base}${path.sep}`));
}

async function loadRegistry() {
  await ensureDir(ROOT);
  return readJson(registryFile, { files: {} });
}

async function saveRegistry(registry) { await atomicWrite(registryFile, JSON.stringify(registry, null, 2)); }

async function listFiles() {
  await ensureDir(APOSTILAS);
  const registry = await loadRegistry();
  const absoluteFiles = await walk(APOSTILAS);
  const realBase = await fsp.realpath(APOSTILAS).catch(() => path.resolve(APOSTILAS));
  const byRelative = new Map();
  let registryChanged = false;
  for (const full of absoluteFiles) {
    const real = await fsp.realpath(full).catch(() => null);
    if (!real || !await realInside(real)) continue;
    const rel = path.relative(realBase, real).split(path.sep).join("/");
    byRelative.set(rel, real);
  }
  for (const [rel, full] of byRelative) {
    if (!registry.files[rel]) {
      registry.files[rel] = { id: randomUUID(), path: rel };
      registryChanged = true;
    }
  }
  if (registryChanged) await saveRegistry(registry);
  const notebooksByFile = new Map((await listNotebooks())
    .filter(notebook => notebook.tipo === "apostila" && notebook.arquivoId)
    .map(notebook => [notebook.arquivoId, notebook]));
  const out = [];
  for (const [rel, full] of byRelative) {
    let info, content;
    try {
      info = await fsp.stat(full);
      content = await fsp.readFile(full);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const entry = registry.files[rel];
    const notebook = notebooksByFile.get(entry.id);
    out.push({
      id: entry.id, name: path.basename(rel), folder: path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel),
      path: rel, size: info.size, mtime: info.mtime.toISOString(), etag: etag(content),
      annotated: content.toString("latin1").includes("/Subtype /Ink") || content.toString("latin1").includes("/Subtype /Highlight"),
      hasNotebook: !!notebook, notebookId: notebook?.id || null, orphan: false
    });
  }
  for (const [rel, entry] of Object.entries(registry.files)) {
    if (!byRelative.has(rel)) {
      const notebook = notebooksByFile.get(entry.id);
      out.push({
        id: entry.id, name: path.basename(rel), folder: path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel),
        path: rel, size: 0, mtime: null, etag: null, annotated: false,
        hasNotebook: !!notebook, notebookId: notebook?.id || null, orphan: true
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

async function findFile(id) {
  const registry = await loadRegistry();
  const found = Object.entries(registry.files).find(([, entry]) => entry.id === id);
  if (!found) return null;
  const rel = found[0];
  const full = path.resolve(APOSTILAS, rel);
  const real = await fsp.realpath(full).catch(() => null);
  if (!real || !await realInside(real) || path.extname(real).toLowerCase() !== ".pdf") return null;
  return { full: real, rel };
}

async function safeRelative(relative) {
  if (!relative || path.isAbsolute(relative) || relative.includes("..")) return null;
  const full = path.resolve(APOSTILAS, relative);
  const real = await fsp.realpath(full).catch(() => null);
  if (!real || !await realInside(real) || path.extname(real).toLowerCase() !== ".pdf") return null;
  return real;
}

module.exports = { listFiles, findFile, safeRelative, loadRegistry, saveRegistry, registryFile, APOSTILAS, ROOT };
