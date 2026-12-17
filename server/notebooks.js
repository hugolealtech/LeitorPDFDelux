const fsp = require("fs").promises;
const path = require("path");
const { randomUUID } = require("crypto");
const { ROOT, ensureDir, atomicWrite, notebookBackup, readJson } = require("./storage");

const dir = path.join(ROOT, "cadernos");
const deletedDir = path.join(ROOT, "cadernos-removidos");
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function newNotebook(type = "livre", arquivoId = null) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), tipo: type, arquivoId, titulo: type === "livre" ? "Caderno sem titulo" : "Caderno da apostila",
    etiquetas: [], pasta: "", criadoEm: now, atualizadoEm: now, versao: 1,
    paginas: [{ id: randomUUID(), titulo: "Pagina 1", html: "", quadros: {} }]
  };
}

async function getNotebook(id) { await ensureDir(dir); return readJson(path.join(dir, `${id}.json`), null); }

async function unlinkNotebookFile(id) {
  const candidates = new Set([path.join(dir, `${id}.json`)]);
  const realDir = await fsp.realpath(dir).catch(() => dir);
  candidates.add(path.join(realDir, `${id}.json`));
  for (const file of candidates) await fsp.unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
}

async function deleteNotebook(id) {
  if (!uuidPattern.test(String(id))) return null;
  const notebook = await getNotebook(id);
  if (!notebook) {
    await unlinkNotebookFile(id);
    await rebuildSearchIndex();
    return null;
  }
  await fsp.rm(path.join(ROOT, "cadernos-backups", id), { recursive: true, force: true });
  if (notebook.tipo === "apostila" && uuidPattern.test(String(notebook.arquivoId || ""))) {
    await ensureDir(deletedDir);
    await atomicWrite(path.join(deletedDir, `${notebook.arquivoId}.json`), JSON.stringify({
      arquivoId: notebook.arquivoId,
      removidoEm: new Date().toISOString()
    }, null, 2));
  }
  await unlinkNotebookFile(id);
  await rebuildSearchIndex();
  return notebook;
}

async function linkedNotebookWasDeleted(fileId) {
  if (!uuidPattern.test(String(fileId))) return false;
  return !!await readJson(path.join(deletedDir, `${fileId}.json`), null);
}

async function clearLinkedNotebookDeletion(fileId) {
  if (!uuidPattern.test(String(fileId))) return;
  await fsp.unlink(path.join(deletedDir, `${fileId}.json`)).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function putNotebook(id, body) {
  await ensureDir(dir);
  const current = await getNotebook(id);
  if (current && Number(body.versao) !== current.versao) {
    const error = new Error("Versao conflitante");
    error.code = "VERSION_CONFLICT";
    error.current = current;
    throw error;
  }
  const now = new Date().toISOString();
  const next = { ...body, id, versao: current ? current.versao + 1 : 1,
    criadoEm: current?.criadoEm || now, atualizadoEm: now };
  if (current) await notebookBackup(id, Buffer.from(JSON.stringify(current, null, 2)));
  await atomicWrite(path.join(dir, `${id}.json`), JSON.stringify(next, null, 2));
  await rebuildSearchIndex();
  return next;
}

async function listNotebooks() {
  await ensureDir(dir);
  const names = await fsp.readdir(dir).catch(() => []);
  const notebooks = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const item = await readJson(path.join(dir, name), null);
    if (item) notebooks.push(item);
  }
  return notebooks;
}

function stripHtml(html) {
  return String(html)
    .replace(/<a\b(?=[^>]*\bclass\s*=\s*(["'])[^"']*\bpage-auto\b[^"']*\1)[^>]*>[\s\S]*?<\/a\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

async function rebuildSearchIndex() {
  await ensureDir(dir);
  const notebooks = await listNotebooks();
  const index = { rebuiltAt: new Date().toISOString(), notebooks: {} };
  for (const n of notebooks) {
    index.notebooks[n.id] = {
      titulo: n.titulo, tipo: n.tipo, arquivoId: n.arquivoId || null,
      etiquetas: n.etiquetas || [], paginas: (n.paginas || []).map(p => ({
        id: p.id, titulo: p.titulo, text: stripHtml(p.html || "")
      }))
    };
  }
  await atomicWrite(path.join(ROOT, "indice-busca.json"), JSON.stringify(index, null, 2));
  return index;
}

module.exports = { dir, newNotebook, getNotebook, putNotebook, deleteNotebook, linkedNotebookWasDeleted, clearLinkedNotebookDeletion, listNotebooks, rebuildSearchIndex, stripHtml };
