const fsp = require("fs").promises;
const path = require("path");
const { randomUUID } = require("crypto");
const { ROOT, ensureDir, atomicWrite, notebookBackup, readJson } = require("./storage");

const dir = path.join(ROOT, "cadernos");

function newNotebook(type = "livre", arquivoId = null) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), tipo: type, arquivoId, titulo: type === "livre" ? "Caderno sem titulo" : "Caderno da apostila",
    etiquetas: [], pasta: "", criadoEm: now, atualizadoEm: now, versao: 1,
    paginas: [{ id: randomUUID(), titulo: "Pagina 1", html: "", quadros: {} }]
  };
}

async function getNotebook(id) { await ensureDir(dir); return readJson(path.join(dir, `${id}.json`), null); }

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
  return String(html).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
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

module.exports = { dir, newNotebook, getNotebook, putNotebook, listNotebooks, rebuildSearchIndex, stripHtml };
