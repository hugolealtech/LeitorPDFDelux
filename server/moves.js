const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");
const { ensureDir, readJson, atomicWrite, copyBackup, etag } = require("./storage");
const { normalizeDisciplineFolder } = require("./disciplines");

const undoLots = new Map();
const UNDO_TTL_MS = 10 * 60 * 1000;

function safeDestination(destination, apostilasDir) {
  const text = String(destination == null ? "" : destination).normalize("NFC");
  if (text === "") return "";
  if (path.isAbsolute(text) || /^[a-zA-Z]:[\\/]/.test(text) || text.includes("..") || /%2e|%2f|%5c/i.test(text)) {
    throw Object.assign(new Error("Destino invalido"), { code: "INVALID_DESTINATION" });
  }
  return text.split(/[\\/]+/).filter(Boolean).map(part => normalizeDisciplineFolder(part)).join("/");
}

async function realInside(real, baseDir) {
  const base = await fsp.realpath(baseDir).catch(() => null);
  return !!base && (real === base || real.startsWith(base + path.sep));
}

async function availableName(destDir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let index = 2;
  let candidate = name;
  while (fs.existsSync(path.join(destDir, candidate))) candidate = `${base} (${index++})${ext}`;
  return candidate;
}

async function atomicMove(source, destination) {
  try {
    await fsp.rename(source, destination);
    return "rename";
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
  }
  const temp = `${destination}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const sourceStat = await fsp.stat(source);
  await fsp.copyFile(source, temp, fs.constants.COPYFILE_EXCL);
  await fsp.chmod(temp, sourceStat.mode);
  const copyStat = await fsp.stat(temp);
  if (copyStat.size !== sourceStat.size) {
    await fsp.unlink(temp).catch(() => {});
    throw Object.assign(new Error("Falha ao verificar copia"), { code: "MOVE_COPY_VERIFY_FAILED" });
  }
  const sourceHash = await sha256(source);
  const copyHash = await sha256(temp);
  if (sourceHash !== copyHash) {
    await fsp.unlink(temp).catch(() => {});
    throw Object.assign(new Error("Falha ao verificar copia"), { code: "MOVE_COPY_VERIFY_FAILED" });
  }
  await fsp.rename(temp, destination);
  await fsp.unlink(source);
  return "copy";
}

async function sha256(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function moveFiles({ ids, destination, policy = "manter ambos", apostilasDir, dataDir }) {
  await ensureDir(apostilasDir);
  const base = path.resolve(apostilasDir);
  const dest = safeDestination(destination, apostilasDir);
  const destDir = dest ? path.resolve(base, dest) : base;
  const destRelative = path.relative(base, destDir);
  if (destRelative.startsWith(".." + path.sep) || path.isAbsolute(destRelative)) throw Object.assign(new Error("Destino invalido"), { code: "INVALID_DESTINATION" });
  await ensureDir(destDir);
  const registryFile = path.join(dataDir, "registro.json");
  const registry = await readJson(registryFile, { files: {} });
  const reverse = [];
  const results = [];
  for (const id of [...new Set(Array.isArray(ids) ? ids : [])]) {
    const candidates = Object.entries(registry.files).filter(([, entry]) => entry.id === id);
    const found = candidates.find(([rel]) => {
      try { return fs.existsSync(path.resolve(apostilasDir, rel)); } catch { return false; }
    }) || candidates[0];
    if (!found) { results.push({ id, sucesso: false, codigo: "FILE_NOT_FOUND", mensagem: "Arquivo nao encontrado" }); continue; }
    const oldRel = found[0];
    let source = path.resolve(base, oldRel);
    const sourceRelative = path.relative(base, source);
    let sourceConfined = fs.existsSync(source) && !sourceRelative.startsWith(".." + path.sep) && !path.isAbsolute(sourceRelative);
    let realSource = await fsp.realpath(source).catch(() => null);
    if (realSource) {
      const realBase = await fsp.realpath(base).catch(() => base);
      if (!sourceConfined) sourceConfined = realSource === realBase || realSource.startsWith(realBase + path.sep);
    }
    if (!realSource || !sourceConfined) { results.push({ id, sucesso: false, codigo: "INVALID_SOURCE", mensagem: "Origem invalida", origemExiste: fs.existsSync(source), origemConfinada: sourceConfined }); continue; }
    const name = path.basename(oldRel);
    let finalName = name;
    const preferred = path.join(destDir, name);
    let finalFull = preferred;
    if (fs.existsSync(preferred) && path.dirname(realSource) === destDir) {
      results.push({ id, ignorado: true, codigo: "IGNORADO", mensagem: "O arquivo ja esta nesta pasta" }); continue;
    }
    if (policy === "ignorar" && fs.existsSync(preferred)) {
      results.push({ id, ignorado: true, codigo: "IGNORADO", mensagem: "Arquivo ignorado por conflito de nome" }); continue;
    }
    if (policy === "manter ambos" && fs.existsSync(preferred)) finalName = await availableName(destDir, name);
    finalFull = path.join(destDir, finalName);
    try {
      if (policy === "substituir" && fs.existsSync(preferred)) {
        await copyBackup(dataDir, id, await fsp.readFile(preferred));
      }
      await atomicMove(realSource, finalFull);
      const finalRel = path.relative(base, finalFull).split(path.sep).join("/");
      delete registry.files[oldRel];
      registry.files[finalRel] = { ...found[1], id, path: finalRel };
      await atomicWrite(registryFile, JSON.stringify(registry, null, 2));
      reverse.push({ id, origin: oldRel, final: finalRel, entry: { ...found[1] } });
      results.push({ id, sucesso: true, movido: true, nomeFinal: finalName, destino: dest, from: oldRel, to: finalRel });
    } catch (error) {
      results.push({ id, sucesso: false, codigo: error.code || "MOVE_ERROR", mensagem: error.message || "Falha ao mover arquivo" });
    }
  }
  if (reverse.length) {
    const token = crypto.randomUUID();
    undoLots.set(token, { expires: Date.now() + UNDO_TTL_MS, items: reverse, apostilasDir, dataDir });
    for (const [key, lot] of undoLots) if (lot.expires < Date.now()) undoLots.delete(key);
  }
  const token = reverse.length ? [...undoLots].filter(([, lot]) => lot.items === reverse)[0]?.[0] : null;
  return { arquivos: results, undoToken: token };
}

async function undoMove({ undoToken, apostilasDir, dataDir }) {
  const lot = undoLots.get(undoToken);
  if (!lot || lot.expires < Date.now()) {
    undoLots.delete(undoToken);
    throw Object.assign(new Error("Lote expirado ou nao encontrado"), { code: "UNDO_EXPIRED" });
  }
  if (lot.apostilasDir !== apostilasDir || lot.dataDir !== dataDir) throw Object.assign(new Error("Lote nao pertence a esta origem"), { code: "UNDO_INVALID" });
  const registryFile = path.join(dataDir, "registro.json");
  const base = path.resolve(apostilasDir);
  const registry = await readJson(registryFile, { files: {} });
  const results = [];
  for (const item of lot.items) {
    const finalFull = path.resolve(base, item.final);
    const originFull = path.resolve(base, item.origin);
    if (!fs.existsSync(finalFull)) { results.push({ id: item.id, sucesso: false, codigo: "UNDO_SOURCE_MISSING", mensagem: "Arquivo movido nao esta mais no destino" }); continue; }
    if (fs.existsSync(originFull)) { results.push({ id: item.id, sucesso: false, codigo: "UNDO_ORIGIN_OCCUPIED", mensagem: "A origem voltou a estar ocupada" }); continue; }
    await ensureDir(path.dirname(originFull));
    await atomicMove(finalFull, originFull);
    delete registry.files[item.final];
    registry.files[item.origin] = { ...(item.entry || {}), id: item.id, path: item.origin };
    results.push({ id: item.id, sucesso: true, desfeito: true });
  }
  await atomicWrite(registryFile, JSON.stringify(registry, null, 2));
  undoLots.delete(undoToken);
  return { arquivos: results };
}

module.exports = { safeDestination, availableName, moveFiles, undoMove };
