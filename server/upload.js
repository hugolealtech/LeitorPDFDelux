const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");
const { randomUUID } = require("crypto");
const { ensureDir, atomicWrite, copyBackup, etag, readJson } = require("./storage");
const { compressPdfBuffer } = require("./compression");

let registryWriteQueue = Promise.resolve();
function withRegistryLock(action) {
  const run = registryWriteQueue.then(action, action);
  registryWriteQueue = run.catch(() => {});
  return run;
}

function normalizeName(originalName = "apostila.pdf") {
  let name = String(originalName).normalize("NFC");
  name = name.replace(/(%2e|%2f|%5c)/gi, "/");
  name = name.split(/[\\/]/).pop();
  name = name.replace(/[\u0000-\u001f\u007f]/g, "");
  name = name.replace(/[<>:"|?*]/g, "_");
  name = name.replace(/[. ]+$/g, "");
  name = name.trim() || "apostila.pdf";
  if (!/\.pdf$/i.test(name)) name += ".pdf";
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
  if (reserved.test(name)) name = `_${name}`;
  const max = 180;
  if (name.length > max) {
    const ext = ".pdf";
    name = name.slice(0, max - ext.length).replace(/[. ]+$/g, "") + ext;
  }
  return name;
}

function normalizeFolder(folder = "") {
  const raw = String(folder || "").normalize("NFC");
  if (!raw.trim()) return [];
  if (path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw) || raw.includes("..") ||
      /%2e|%2f|%5c/i.test(raw)) throw Object.assign(new Error("Pasta de destino invalida"), { code: "INVALID_FOLDER" });
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  const maxDepth = Number(process.env.MAX_FOLDER_DEPTH || 3);
  if (!parts.length || parts.length > maxDepth) throw Object.assign(new Error("Profundidade da pasta invalida"), { code: "INVALID_FOLDER" });
  return parts.map(part => {
    if (part === "." || part === ".." || /[\u0000-\u001f\u007f]/.test(part)) throw Object.assign(new Error("Pasta de destino invalida"), { code: "INVALID_FOLDER" });
    return part.replace(/[<>:"|?*]/g, "_").replace(/[. ]+$/g, "").trim();
  }).filter(Boolean);
}

async function ensureDiskSpace(apostilasDir, minimumBytes, statfs = fs.statfs) {
  const stats = await new Promise((resolve, reject) => statfs(apostilasDir, (error, value) => error ? reject(error) : resolve(value)));
  const available = Number(stats.bsize) * Number(stats.bavail);
  if (available < minimumBytes) throw Object.assign(new Error("Espaco em disco insuficiente"), { code: "DISK_FULL" });
  return available;
}

async function walkPdfs(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walkPdfs(full));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".pdf")) files.push(full);
  }
  return files;
}

async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const handle = fs.createReadStream(file);
  for await (const chunk of handle) hash.update(chunk);
  return hash.digest("hex");
}

async function findDuplicate(hash, apostilasDir, dataDir) {
  if (dataDir) {
    const registry = await readJson(path.join(dataDir, "registro.json"), { files: {} });
    for (const [relative, entry] of Object.entries(registry.files || {})) {
      const registeredPath = path.join(apostilasDir, ...relative.split("/"));
      if (entry.sha256Original === hash && await fsp.access(registeredPath).then(() => true, () => false)) return registeredPath;
    }
  }
  for (const file of await walkPdfs(apostilasDir)) {
    if (await sha256File(file) === hash) return file;
  }
  return null;
}

async function validatePdf(tempPath) {
  let pdfjs;
  try {
    if (typeof Promise.withResolvers !== "function") {
      Object.defineProperty(Promise, "withResolvers", { configurable: true, writable: true, value() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; } });
    }
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  catch (error) { throw Object.assign(new Error("PDF.js indisponivel no servidor"), { code: "PDF_VALIDATION_UNAVAILABLE" }); }
  try {
    const task = pdfjs.getDocument({ url: tempPath, disableWorker: true, isEvalSupported: false });
    await task.promise;
  } catch (error) {
    if (/password|encrypt/i.test(String(error?.name || "") + " " + String(error?.message || ""))) {
      throw Object.assign(new Error("PDF protegido por senha ou criptografado"), { code: "PDF_PROTECTED" });
    }
    throw Object.assign(new Error("PDF corrompido ou invalido"), { code: "INVALID_PDF" });
  }
}

function availableName(destDir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let index = 2;
  let candidate = name;
  while (fs.existsSync(path.join(destDir, candidate))) {
    candidate = `${base} (${index++})${ext}`;
  }
  return candidate;
}

async function streamFile(fileStream, tempPath, limitBytes) {
  await fsp.unlink(tempPath).catch(() => {});
  const write = fs.createWriteStream(tempPath, { flags: "wx", mode: 0o600 });
  const hash = crypto.createHash("sha256");
  let size = 0;
  let signature = Buffer.alloc(0);
  let sha256;
  await new Promise((resolve, reject) => {
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      write.destroy();
      fileStream.destroy();
      reject(error);
    };
    fileStream.on("data", chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > limitBytes) {
        fail(Object.assign(new Error("Arquivo excede o tamanho permitido"), { code: "PDF_TOO_LARGE" }));
        return;
      }
      if (signature.length < 5) signature = Buffer.concat([signature, chunk]).subarray(0, 5);
      hash.update(chunk);
      if (!write.write(chunk)) fileStream.pause();
    });
    write.on("drain", () => fileStream.resume());
    write.on("error", fail);
    fileStream.on("error", fail);
    fileStream.on("end", async () => {
      write.end();
    });
    write.on("finish", async () => {
      if (settled) return;
      try {
        const handle = await fsp.open(tempPath, "r+");
        await handle.sync();
        await handle.close();
        settled = true;
        sha256 = hash.digest("hex");
        resolve({ size, signature: signature.toString("ascii"), sha256 });
      } catch (error) { fail(error); }
    });
  });
  return { size, signature: signature.toString("ascii"), sha256 };
}

async function processUploadedFile({ fileStream, originalName, apostilasDir, dataDir, folderParts = [], policy = "manter ambos", limitBytes, minimumFreeBytes, statfs, compress = false }) {
  await ensureDir(apostilasDir);
  await ensureDiskSpace(apostilasDir, minimumFreeBytes, statfs);
  const destDir = path.join(apostilasDir, ...folderParts);
  const realBase = await fsp.realpath(apostilasDir);
  await ensureDir(destDir);
  const realDest = await fsp.realpath(destDir);
  if (realDest !== realBase && !realDest.startsWith(realBase + path.sep)) throw Object.assign(new Error("Pasta de destino invalida"), { code: "INVALID_FOLDER" });
  const tempPath = path.join(destDir, `.upload-${randomUUID()}.tmp`);
  let result;
  try {
    result = await streamFile(fileStream, tempPath, limitBytes);
  } catch (error) {
    await fsp.unlink(tempPath).catch(() => {});
    throw error;
  }
  if (!String(originalName).toLowerCase().endsWith(".pdf")) {
    await fsp.unlink(tempPath).catch(() => {});
    throw Object.assign(new Error("A extensao do arquivo precisa ser .pdf"), { code: "INVALID_EXTENSION" });
  }
  if (!result.signature.startsWith("%PDF-")) {
    await fsp.unlink(tempPath).catch(() => {});
    throw Object.assign(new Error("O arquivo nao possui assinatura PDF valida"), { code: "INVALID_PDF" });
  }
  try { await validatePdf(tempPath); }
  catch (error) {
    await fsp.unlink(tempPath).catch(() => {});
    throw error;
  }
  const hash = result.sha256;
  const originalSize = result.size;
  let compressionInfo = { metodo: "original", motivo: "compactacao desativada" };
  if (compress && originalSize <= Number(compress.maxBytes || Infinity)) {
    let replacement;
    try {
      const available = await ensureDiskSpace(apostilasDir, Number(minimumFreeBytes || 0) + originalSize, statfs);
      if (available < Number(minimumFreeBytes || 0) + originalSize) throw new Error("Espaco insuficiente para arquivo temporario de compactacao");
      const source = await fsp.readFile(tempPath);
      const compressed = await compressPdfBuffer(source, { nivel: compress.nivel, compressor: compress.compressor });
      if (compressed.bytes.length < originalSize && compressed.pageCount > 0) {
        replacement = `${tempPath}.compressed`;
        const handle = await fsp.open(replacement, "wx", 0o600);
        try { await handle.writeFile(compressed.bytes); await handle.sync(); } finally { await handle.close(); }
        await fsp.rename(replacement, tempPath);
        result.size = compressed.bytes.length;
        compressionInfo = { metodo: compressed.method, economiaBytes: originalSize - result.size };
      } else compressionInfo = { metodo: "original", motivo: "ja otimizado" };
    } catch (failure) {
      compressionInfo = { metodo: "original", motivo: failure?.code === "UPLOAD_COMPRESSION_TOO_LARGE" ? "limite de tamanho" : "falha na compactacao" };
    } finally {
      if (replacement) await fsp.rm(replacement, { force: true }).catch(() => {});
    }
  } else if (compress) compressionInfo = { metodo: "original", motivo: "limite de tamanho" };
  const duplicatePath = await findDuplicate(hash, apostilasDir, dataDir);
  const duplicateRelative = duplicatePath ? path.relative(apostilasDir, duplicatePath).split(path.sep).join("/") : null;
  const name = normalizeName(originalName);
  return withRegistryLock(async () => {
    const registryFile = path.join(dataDir, "registro.json");
    await ensureDir(dataDir);
    const registry = await readJson(registryFile, { files: {} });
    const relFolder = folderParts.join("/");
    const preferredRelative = relFolder ? `${relFolder}/${name}` : name;
    let finalRelative = preferredRelative;
    let finalPath = path.join(destDir, name);
    let registryId;
    let ignored = false;

    if (policy === "ignorar" && fs.existsSync(finalPath)) {
      ignored = true;
    } else if (policy === "substituir" && fs.existsSync(finalPath)) {
      const oldContent = await fsp.readFile(finalPath);
      const existingEntry = Object.entries(registry.files).find(([rel]) => rel === preferredRelative);
      registryId = existingEntry?.[1]?.id || randomUUID();
      await copyBackup(dataDir, registryId, oldContent);
    } else if (policy !== "substituir") {
      finalRelative = availableName(destDir, name);
      finalPath = path.join(destDir, finalRelative);
    }
    if (ignored) {
      await fsp.unlink(tempPath).catch(() => {});
      return { ignored: true, name, duplicadoDe: duplicateRelative };
    }

    if (policy === "substituir" && fs.existsSync(finalPath)) {
      await fsp.rename(tempPath, finalPath);
    } else {
      let linkError;
      try { await fsp.link(tempPath, finalPath); }
      catch (error) { linkError = error; }
      if (linkError) {
        await fsp.unlink(tempPath).catch(() => {});
        if (linkError.code === "EEXIST") throw Object.assign(new Error("Arquivo mudou durante o upload"), { code: "UPLOAD_CONFLICT" });
        throw linkError;
      }
      await fsp.unlink(tempPath).catch(() => {});
    }

    const finalContent = await fsp.readFile(finalPath);
    if (!registryId) registryId = randomUUID();
    const finalRelativeFromDisk = path.relative(apostilasDir, finalPath).split(path.sep).join("/");
    const previousEntry = registry.files[finalRelativeFromDisk] || {};
    registry.files[finalRelativeFromDisk] = { ...previousEntry, id: registryId, path: finalRelativeFromDisk, sha256Original: hash };
    await atomicWrite(registryFile, JSON.stringify(registry, null, 2));
    return {
      id: registryId, nome: path.basename(finalRelativeFromDisk), nomeFinal: path.basename(finalRelativeFromDisk),
      pasta: relFolder, tamanho: finalContent.length, size: finalContent.length,
      etag: etag(finalContent), duplicadoDe: duplicateRelative,
      tamanhoOriginal: originalSize, tamanhoFinal: finalContent.length, compactacao: compressionInfo
    };
  });
}

module.exports = {
  normalizeName,
  normalizeFolder,
  ensureDiskSpace,
  validatePdf,
  findDuplicate,
  availableName,
  processUploadedFile
};
