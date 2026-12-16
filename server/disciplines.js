const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");
const { ensureDir, atomicWrite, readJson } = require("./storage");
const { normalizeFolder } = require("./upload");

function normalizeDisciplineFolder(name) {
  let value = String(name == null ? "" : name).normalize("NFC");
  value = value.replace(/(%2e|%2f|%5c)/gi, "/");
  value = value.split(/[\\/]/).pop();
  value = value.replace(/[\u0000-\u001f\u007f]/g, "");
  value = value.replace(/[<>:"|?*\\/]/g, "_").replace(/\s+/g, " ").trim();
  value = value.replace(/[. ]+$/g, "").trim();
  if (!value) value = "DISCIPLINA";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) value = `_${value}`;
  if (value === "." || value === "..") value = "DISCIPLINA";
  const max = 120;
  if (value.length > max) value = value.slice(0, max).replace(/[. ]+$/g, "").trim();
  return value;
}

function validateImportObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Object.assign(new Error("JSON invalido"), { code: "INVALID_IMPORT_JSON" });
  if (!Array.isArray(value.disciplines)) throw Object.assign(new Error('O JSON precisa conter a chave "disciplines"'), { code: "DISCIPLINES_MISSING" });
  const items = [];
  for (const item of value.disciplines) {
    if (!item || typeof item !== "object" || typeof item.name !== "string" || !item.name.trim()) {
      throw Object.assign(new Error("Uma disciplina no arquivo nao possui nome valido"), { code: "INVALID_DISCIPLINE" });
    }
    items.push({
      idOrigem: typeof item.id === "string" ? item.id : crypto.randomUUID(),
      nome: item.name,
      cor: /^#[0-9a-f]{6}$/i.test(String(item.color || "")) ? String(item.color) : "#64748b",
      peso: typeof item.weight === "number" ? item.weight : 1,
      arquivada: item.archived === true
    });
  }
  return items;
}

async function realInside(real, baseDir) {
  const base = await fsp.realpath(baseDir).catch(() => null);
  return !!base && (real === base || real.startsWith(base + path.sep));
}

async function loadDisciplines(dataDir) {
  await ensureDir(dataDir);
  return readJson(path.join(dataDir, "disciplinas.json"), { disciplinas: [] });
}

async function saveDisciplines(dataDir, data) {
  await ensureDir(dataDir);
  await atomicWrite(path.join(dataDir, "disciplinas.json"), JSON.stringify(data, null, 2));
}

async function previewImport(imported, apostilasDir, dataDir) {
  await ensureDir(apostilasDir);
  const baseReal = await fsp.realpath(apostilasDir);
  const saved = await loadDisciplines(dataDir);
  const existingDirs = await fsp.readdir(apostilasDir, { withFileTypes: true }).catch(() => []);
  const dirNames = new Set(existingDirs.filter(item => item.isDirectory()).map(item => item.name));
  const result = [];
  for (let index = 0; index < imported.length; index++) {
    const item = imported[index];
    const folder = normalizeDisciplineFolder(item.nome);
    const full = path.resolve(apostilasDir, folder);
    const real = await fsp.realpath(full).catch(() => null);
    if (full !== path.resolve(baseReal, folder) || (real && !await realInside(real, apostilasDir))) {
      throw Object.assign(new Error("Caminho de pasta invalido"), { code: "INVALID_FOLDER" });
    }
    const savedById = saved.disciplinas.find(d => d.idOrigem === item.idOrigem);
    let status = "nova";
    if (savedById) status = "já existe";
    else if (dirNames.has(folder)) status = "já existe";
    else if ([...dirNames].some(name => name.toLocaleLowerCase("pt-BR") === folder.toLocaleLowerCase("pt-BR"))) status = "conflito de nome";
    result.push({
      idOrigem: item.idOrigem,
      nomeOriginal: item.nome,
      nomePasta: folder,
      cor: item.cor,
      peso: item.peso,
      arquivada: item.arquivada,
      selecionada: !item.arquivada,
      status,
      ordem: index
    });
  }
  return result;
}

async function commitImport(preview, apostilasDir, dataDir) {
  await ensureDir(apostilasDir);
  const baseReal = await fsp.realpath(apostilasDir);
  const saved = await loadDisciplines(dataDir);
  const selected = preview.filter(item => item.selecionada !== false);
  for (let index = 0; index < selected.length; index++) {
    const item = selected[index];
    const folder = normalizeDisciplineFolder(item.nomePasta || item.nomeOriginal);
    const full = path.resolve(apostilasDir, folder);
    if (!full.startsWith(baseReal + path.sep) && full !== baseReal) throw Object.assign(new Error("Caminho de pasta invalido"), { code: "INVALID_FOLDER" });
    await ensureDir(full);
    const existing = saved.disciplinas.find(d => d.idOrigem === item.idOrigem);
    if (existing) {
      existing.nome = item.nomeOriginal || existing.nome;
      existing.cor = item.cor || existing.cor;
      existing.peso = item.peso ?? existing.peso;
      existing.pasta = existing.pasta || folder;
      existing.ordem = typeof item.ordem === "number" ? item.ordem : index;
      existing.arquivada = item.arquivada === true;
    } else {
      saved.disciplinas.push({
        idOrigem: item.idOrigem,
        nome: item.nomeOriginal || folder,
        cor: item.cor || "#64748b",
        peso: item.peso ?? 1,
        pasta: folder,
        ordem: typeof item.ordem === "number" ? item.ordem : index,
        arquivada: item.arquivada === true
      });
    }
  }
  await saveDisciplines(dataDir, saved);
  return saved.disciplinas.sort((a, b) => a.ordem - b.ordem);
}

async function createFolder(nome, apostilasDir, parent = "") {
  const rawName = String(nome == null ? "" : nome).normalize("NFC").trim();
  if (!rawName || rawName === "." || rawName === ".." || /[\\/]/.test(rawName) || /%2e|%2f|%5c/i.test(rawName)) {
    throw Object.assign(new Error("Nome de pasta invalido"), { code: "INVALID_FOLDER" });
  }
  const parentParts = normalizeFolder(parent);
  const folderName = normalizeDisciplineFolder(rawName);
  const parts = normalizeFolder([...parentParts, folderName].join("/"));
  const relative = parts.join("/");
  const maxDepth = Number(process.env.MAX_FOLDER_DEPTH || 3);
  if (!parts.length || parts.length > maxDepth) {
    throw Object.assign(new Error("Profundidade da pasta invalida"), { code: "INVALID_FOLDER" });
  }
  const base = await fsp.realpath(apostilasDir);
  const parentPath = path.resolve(base, ...parts.slice(0, -1));
  const parentReal = await fsp.realpath(parentPath).catch(() => null);
  if (!parentReal || !await realInside(parentReal, base)) {
    throw Object.assign(new Error("Pasta pai invalida"), { code: "INVALID_FOLDER" });
  }
  const full = path.join(parentReal, parts.at(-1));
  try { await fsp.mkdir(full); }
  catch (error) {
    if (error.code === "EEXIST") throw Object.assign(new Error("Ja existe uma pasta com esse nome"), { code: "FOLDER_EXISTS" });
    throw error;
  }
  const real = await fsp.realpath(full).catch(() => null);
  if (!real || !await realInside(real, base)) {
    await fsp.rmdir(full).catch(() => {});
    throw Object.assign(new Error("Caminho de pasta invalido"), { code: "INVALID_FOLDER" });
  }
  return relative;
}

async function listFolders(apostilasDir) {
  await ensureDir(apostilasDir);
  const base = await fsp.realpath(apostilasDir);
  const folders = [];
  async function visit(directory, prefix = "") {
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(directory, entry.name);
      const real = await fsp.realpath(full).catch(() => null);
      if (!real || !await realInside(real, base)) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      folders.push(relative);
      await visit(real, relative);
    }
  }
  await visit(base);
  return folders.sort((a, b) => a.localeCompare(b, "pt-BR"));
}

async function renameFolder(oldFolder, newFolderName, apostilasDir, dataDir) {
  const old = normalizeDisciplineFolder(oldFolder);
  const next = normalizeDisciplineFolder(newFolderName);
  const base = await fsp.realpath(apostilasDir);
  const oldFull = path.resolve(apostilasDir, old);
  const nextFull = path.resolve(apostilasDir, next);
  if (!oldFull.startsWith(base + path.sep) || !nextFull.startsWith(base + path.sep) || oldFull === nextFull) throw Object.assign(new Error("Caminho de pasta invalido"), { code: "INVALID_FOLDER" });
  if (!fs.existsSync(oldFull)) throw Object.assign(new Error("Pasta nao encontrada"), { code: "FOLDER_NOT_FOUND" });
  if (fs.existsSync(nextFull)) throw Object.assign(new Error("Ja existe uma pasta com esse nome"), { code: "FOLDER_EXISTS" });
  await fsp.rename(oldFull, nextFull);
  const saved = await loadDisciplines(dataDir);
  for (const discipline of saved.disciplinas) {
    if (discipline.pasta === old) discipline.pasta = next;
  }
  await saveDisciplines(dataDir, saved);
  const registryFile = path.join(dataDir, "registro.json");
  const registry = await readJson(registryFile, { files: {} });
  const moved = {};
  for (const [rel, entry] of Object.entries(registry.files)) {
    if (rel === old || rel.startsWith(old + "/")) moved[rel.replace(/^[^/]+/, next)] = entry;
    else moved[rel] = entry;
  }
  await atomicWrite(registryFile, JSON.stringify({ ...registry, files: moved }, null, 2));
  return next;
}

async function deleteFolder(folder, apostilasDir, dataDir) {
  const parts = normalizeFolder(folder);
  const name = parts.join("/");
  if (!parts.length) throw Object.assign(new Error("Pasta invalida"), { code: "INVALID_FOLDER" });
  const base = await fsp.realpath(apostilasDir);
  const full = path.resolve(base, ...parts);
  const real = await fsp.realpath(full).catch(() => null);
  if (!real || !await realInside(real, base)) throw Object.assign(new Error("Pasta nao encontrada"), { code: "FOLDER_NOT_FOUND" });
  if ((await fsp.readdir(full)).length) throw Object.assign(new Error("A pasta precisa estar vazia"), { code: "FOLDER_NOT_EMPTY" });
  await fsp.rmdir(full);
  if (parts.length === 1) {
    const saved = await loadDisciplines(dataDir);
    saved.disciplinas = saved.disciplinas.filter(d => d.pasta !== name);
    await saveDisciplines(dataDir, saved);
  }
  return true;
}

module.exports = { normalizeDisciplineFolder, validateImportObject, previewImport, commitImport, createFolder, listFolders, renameFolder, deleteFolder, loadDisciplines };
