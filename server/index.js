const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { PDFDocument } = require("pdf-lib");
const JSZip = require("jszip");
const TurndownService = require("turndown");
const Busboy = require("busboy");
const os = require("node:os");
const { spawn, spawnSync } = require("node:child_process");

const { ROOT, APOSTILAS, EXPORTACAO, ensureDir, atomicWrite, copyBackup, etag, readJson } = require("./storage");
const { listFiles, findFile, loadRegistry, saveRegistry, safeRelative } = require("./files");
const { newNotebook, getNotebook, putNotebook, deleteNotebook, linkedNotebookWasDeleted, clearLinkedNotebookDeletion, listNotebooks, rebuildSearchIndex, stripHtml } = require("./notebooks");
const { normalizeFolder, processUploadedFile } = require("./upload");
const disciplines = require("./disciplines");
const fileMoves = require("./moves");

const app = express();
const port = Number(process.env.PORT || 8096);
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
if (process.env.AUTH_TOKEN) {
  app.use((req, res, next) => {
    const [scheme, token] = (req.headers.authorization || "").split(" ");
    if (scheme === "Bearer" && token === process.env.AUTH_TOKEN) return next();
    res.setHeader("WWW-Authenticate", 'Bearer realm="Leitor de Apostilas"');
    res.status(401).json({ code: "UNAUTHORIZED", message: "Autenticacao necessaria" });
  });
}
app.use("/api", express.json({ limit: "12mb" }));
const writeLimit = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });
let compressionActive = false;
const compressionQueue = [];

function error(res, status, code, message) { res.status(status).json({ code, message }); }

function ghostscriptAvailable() {
  try { return spawnSync("gs", ["-v"], { stdio: "ignore", timeout: 5000 }).status === 0; }
  catch (error) { return false; }
}

function runCompressionQueue(task) {
  return new Promise((resolve, reject) => {
    compressionQueue.push({ task, resolve, reject });
    drainCompressionQueue();
  });
}

async function drainCompressionQueue() {
  if (compressionActive) return;
  const next = compressionQueue.shift();
  if (!next) return;
  compressionActive = true;
  try { next.resolve(await next.task()); }
  catch (error) { next.reject(error); }
  finally { compressionActive = false; drainCompressionQueue(); }
}

async function ghostscriptCompress(inputPath, outputPath, nivel) {
  const profiles = { leve: "/printer", equilibrado: "/ebook", maximo: "/screen" };
  const args = ["-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.6", `-dPDFSETTINGS=${profiles[nivel]}`, "-dSAFER", "-dNOPAUSE", "-dBATCH", "-dQUIET", "-dDetectDuplicateImages=true", "-dCompressFonts=true", "-dSubsetFonts=true", `-sOutputFile=${outputPath}`, inputPath];
  return new Promise((resolve, reject) => {
    const child = spawn("gs", args, { stdio: "ignore", timeout: 120_000 });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error("Ghostscript falhou")); });
  });
}

app.get("/health", (req, res) => res.status(200).json({ status: "ok" }));
app.get("/api/config", (req, res) => res.json({
  maxPdfSizeMb: Number(process.env.MAX_PDF_SIZE_MB || 200),
  maxUploadFiles: Number(process.env.MAX_UPLOAD_FILES || 20),
  maxFolderDepth: Number(process.env.MAX_FOLDER_DEPTH || 3),
  uploadConcurrency: Number(process.env.UPLOAD_CONCURRENCY || 2),
  pdfCompression: { ghostscript: ghostscriptAvailable(), nivelPadrao: "equilibrado" }
}));

app.post("/api/export/compress", writeLimit, express.raw({ type: "application/pdf", limit: `${process.env.MAX_PDF_SIZE_MB || 200}mb` }), async (req, res, next) => {
  const started = Date.now();
  let tempDir;
  try {
    if (!req.body || req.body.length < 5 || req.body.subarray(0, 5).toString("ascii") !== "%PDF-") {
      return error(res, 400, "INVALID_PDF", "Arquivo nao possui assinatura PDF valida");
    }
    let original;
    try { original = await PDFDocument.load(req.body, { updateMetadata: false }); }
    catch (failure) { return error(res, 400, "INVALID_PDF", "O PDF nao pode ser aberto"); }
    const pageCount = original.getPageCount();
    tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "leitor-pdf-"));
    const inputPath = path.join(tempDir, "original.pdf");
    const ghostscriptPath = path.join(tempDir, "ghostscript.pdf");
    await fsp.writeFile(inputPath, req.body, { mode: 0o600 });

    const nivel = ["leve", "equilibrado", "maximo"].includes(String(req.query.nivel)) ? String(req.query.nivel) : "equilibrado";
    const candidates = [];
    await runCompressionQueue(async () => {
      if (ghostscriptAvailable()) {
        try {
          await ghostscriptCompress(inputPath, ghostscriptPath, nivel);
          const bytes = await fsp.readFile(ghostscriptPath);
          candidates.push({ method: "ghostscript", bytes });
        } catch (failure) {}
      }

      try {
        const loaded = await PDFDocument.load(req.body, { updateMetadata: false });
        const bytes = Buffer.from(await loaded.save({ useObjectStreams: true }));
        candidates.push({ method: "pdf-lib", bytes });
      } catch (failure) {}
      return candidates;
    });

    let selected = { method: "original", bytes: Buffer.from(req.body) };
    for (const candidate of candidates) {
      if (candidate.bytes.length >= selected.bytes.length) continue;
      try {
        const validated = await PDFDocument.load(candidate.bytes, { updateMetadata: false });
        if (validated.getPageCount() === pageCount) selected = candidate;
      } catch (failure) {}
    }

    if (selected.method !== "original") {
      try {
        const validated = await PDFDocument.load(selected.bytes, { updateMetadata: false });
        if (validated.getPageCount() !== pageCount) selected = { method: "original", bytes: Buffer.from(req.body) };
      } catch (failure) { selected = { method: "original", bytes: Buffer.from(req.body) }; }
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=\"apostila-compactada.pdf\"");
    res.setHeader("X-Original-Size", String(req.body.length));
    res.setHeader("X-Compressed-Size", String(selected.bytes.length));
    res.setHeader("X-Compression-Method", selected.method);
    console.log(JSON.stringify({ level: "info", event: "pdf_compress", tamanhoOriginal: req.body.length, tamanhoComprimido: selected.bytes.length, metodo: selected.method, duracaoMs: Date.now() - started }));
    res.send(selected.bytes);
  } catch (failure) {
    if (failure.type === "entity.too.large") return error(res, 413, "PDF_TOO_LARGE", "PDF excede o tamanho permitido");
    next(failure);
  } finally {
    if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
});

app.get("/api/disciplines", async (req, res, next) => {
  try {
    const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
    const saved = await disciplines.loadDisciplines(dataDir);
    res.json(saved.disciplinas || []);
  } catch (error) { next(error); }
});

app.post("/api/disciplines/import/preview", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  const limit = Number(process.env.MAX_IMPORT_JSON_MB || 25) * 1024 * 1024;
  const parser = Busboy({ headers: req.headers, limits: { files: 1, fileSize: limit } });
  let jsonBuffer = Buffer.alloc(0);
  let tooLarge = false;
  parser.on("file", (field, stream) => {
    const chunks = [];
    stream.on("data", chunk => chunks.push(chunk));
    stream.on("limit", () => { tooLarge = true; });
    stream.on("end", () => { jsonBuffer = Buffer.concat(chunks); });
  });
  parser.on("close", async () => {
    try {
      if (tooLarge || jsonBuffer.length > limit) return error(res, 413, "IMPORT_TOO_LARGE", "O arquivo JSON excede o limite");
      let parsed;
      try { parsed = JSON.parse(jsonBuffer.toString("utf8")); }
      catch (e) { return error(res, 400, "INVALID_IMPORT_JSON", "JSON invalido"); }
      const imported = disciplines.validateImportObject(parsed);
      const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
      const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
      const preview = await disciplines.previewImport(imported, apostilasDir, dataDir);
      res.json({ disciplinas: preview });
    } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
  });
  req.pipe(parser);
});

app.post("/api/disciplines/import/commit", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
    const preview = Array.isArray(req.body?.disciplinas) ? req.body.disciplinas : [];
    if (!preview.length) return error(res, 400, "INVALID_SELECTION", "Nenhuma disciplina selecionada");
    const committed = await disciplines.commitImport(preview, apostilasDir, dataDir);
    res.json({ disciplinas: committed });
  } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
});

app.get("/api/folders", async (req, res, next) => {
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    res.json(await disciplines.listFolders(apostilasDir));
  } catch (error) { next(error); }
});

app.post("/api/folders", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    await ensureDir(apostilasDir);
    const folder = await disciplines.createFolder(req.body?.nome, apostilasDir, req.body?.parent || "");
    res.status(201).json({ nome: folder });
  } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
});

app.patch("/api/folders/:folder", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
    const folder = await disciplines.renameFolder(req.params.folder, req.body?.nome, apostilasDir, dataDir);
    res.json({ nome: folder });
  } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
});

app.delete("/api/folders/:folder", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
    await disciplines.deleteFolder(req.params.folder, apostilasDir, dataDir);
    res.status(204).end();
  } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
});

app.delete("/api/folders", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
    await disciplines.deleteFolder(req.body?.pasta, apostilasDir, dataDir);
    res.status(204).end();
  } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
});

app.use("/pdfjs", express.static(path.join(__dirname, "..", "public", "pdfjs"), {
  setHeaders(res, file) {
    if (file.endsWith(".mjs")) res.setHeader("Content-Type", "text/javascript");
    if (file.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
  }
}));
app.use("/vendor", express.static(path.join(__dirname, "..", "public", "vendor")));

app.get("/api/files", async (req, res, next) => {
  try { res.json(await listFiles()); } catch (e) { next(e); }
});

app.delete("/api/files/:id", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  let found, linkedNotebook, content;
  const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
  try {
    const registryAtStart = await loadRegistry();
    const registeredEntry = Object.entries(registryAtStart.files).find(([, entry]) => entry.id === req.params.id);
    if (!registeredEntry) return error(res, 404, "FILE_NOT_FOUND", "Apostila nao encontrada");
    found = await findFile(req.params.id);
    if (found) {
      try { content = await fsp.readFile(found.full); }
      catch (readError) {
        if (readError.code === "ENOENT") found = null;
        else throw readError;
      }
    }
    linkedNotebook = (await listNotebooks()).find(item => item.tipo === "apostila" && item.arquivoId === req.params.id) || null;
    await fsp.rm(path.join(dataDir, "backups", req.params.id), { recursive: true, force: true });
    if (linkedNotebook && !await deleteNotebook(linkedNotebook.id)) {
      return error(res, 409, "NOTEBOOK_CONFLICT", "O caderno vinculado mudou durante a exclusao");
    }
    if (found) {
      try { await fsp.unlink(found.full); }
      catch (unlinkError) { if (unlinkError.code !== "ENOENT") throw unlinkError; }
    }
    const registry = await loadRegistry();
    for (const [relative, entry] of Object.entries(registry.files)) {
      if (entry.id === req.params.id) delete registry.files[relative];
    }
    await saveRegistry(registry);
    console.log(JSON.stringify({ level: "info", event: "file_delete", id: req.params.id, nome: path.basename(registeredEntry[0]), tamanho: content?.length || 0, resultado: "sucesso" }));
    return res.status(204).end();
  } catch (failure) {
    try {
      if (found && content && !fs.existsSync(found.full)) await atomicWrite(found.full, content);
      if (linkedNotebook && !await getNotebook(linkedNotebook.id)) {
        await clearLinkedNotebookDeletion(req.params.id);
        await putNotebook(linkedNotebook.id, linkedNotebook);
      }
    } catch (restoreError) {
      console.error(JSON.stringify({ level: "error", event: "file_delete_restore", id: req.params.id, message: restoreError.message }));
      return next(new AggregateError([failure, restoreError], "Falha ao excluir e restaurar PDF"));
    }
    next(failure);
  }
});

app.post("/api/files/move", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
    const policy = ["manter ambos", "substituir", "ignorar"].includes(String(req.body?.conflito).toLowerCase()) ? String(req.body.conflito).toLowerCase() : "manter ambos";
    const response = await fileMoves.moveFiles({ ids: req.body?.ids, destination: req.body?.destino, policy, apostilasDir, dataDir });
    const moved = response.arquivos.filter(item => item.sucesso).length;
    for (const item of response.arquivos) console.log(JSON.stringify({ level: "info", event: "file_move", id: item.id, resultado: item.sucesso ? "movido" : (item.ignorado ? "ignorado" : "erro"), codigo: item.codigo || null, origemExiste: item.origemExiste ?? null, origemConfinada: item.origemConfinada ?? null }));
    res.json({ movidos: moved, ...response });
  } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
});

app.post("/api/files/move/undo", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const apostilasDir = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
    const dataDir = path.resolve(process.env.DATA_DIR || ROOT);
    const response = await fileMoves.undoMove({ undoToken: req.body?.undoToken, apostilasDir, dataDir });
    res.json(response);
  } catch (e) { if (e.code) return error(res, 400, e.code, e.message); next(e); }
});

app.post("/api/files/upload", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  if (!req.headers["content-type"]?.startsWith("multipart/form-data")) return error(res, 400, "INVALID_MULTIPART", "Envie os arquivos como multipart/form-data");
  const parser = Busboy({ headers: req.headers, limits: { files: Number(process.env.MAX_UPLOAD_FILES || 20), fileSize: Number(process.env.MAX_PDF_SIZE_MB || 200) * 1024 * 1024 } });
  let folder = "";
  let policy = "manter ambos";
  let fileCount = 0;
  const jobs = [];
  const results = [];
  parser.on("field", (name, value) => {
    if (name === "pasta") folder = value;
    if (name === "conflito") {
      const allowed = new Set(["manter ambos", "substituir", "ignorar"]);
      if (allowed.has(String(value).toLowerCase())) policy = String(value).toLowerCase();
    }
  });
  parser.on("file", (fieldName, fileStream, info) => {
    fileCount++;
    if (fieldName !== "files" && fieldName !== "file") { fileStream.resume(); jobs.push(Promise.resolve({ sucesso: false, codigo: "INVALID_FIELD", mensagem: "Campo de arquivo invalido" })); return; }
    if (fileCount > Number(process.env.MAX_UPLOAD_FILES || 20)) { fileStream.resume(); jobs.push(Promise.resolve({ sucesso: false, codigo: "TOO_MANY_FILES", mensagem: "Quantidade de arquivos excede o limite" })); return; }
    const job = (async () => {
      let folderParts = [];
      try {
        await new Promise(resolve => setTimeout(resolve, 50));
        folderParts = normalizeFolder(folder);
        const uploadApostilas = path.resolve(process.env.APOSTILAS_DIR || APOSTILAS);
        const uploadData = path.resolve(process.env.DATA_DIR || ROOT);
        const result = await processUploadedFile({
          fileStream,
          originalName: info.filename,
          apostilasDir: uploadApostilas,
          dataDir: uploadData,
          folderParts,
          policy,
          limitBytes: Number(process.env.MAX_PDF_SIZE_MB || 200) * 1024 * 1024,
          minimumFreeBytes: Number(process.env.MIN_FREE_DISK_MB || 100) * 1024 * 1024
        });
        console.log(JSON.stringify({ level: "info", event: "upload", nomeFinal: result.nomeFinal, tamanho: result.tamanho, resultado: result.ignored ? "ignorado" : "sucesso" }));
        return { sucesso: !result.ignored, ignored: result.ignored, codigo: result.ignored ? "IGNORADO" : undefined, mensagem: result.ignored ? "Arquivo ignorado" : "Arquivo enviado", ...result };
      } catch (error) {
        console.log(JSON.stringify({ level: "warn", event: "upload", nomeFinal: info.filename, tamanho: null, resultado: "erro", codigo: error.code }));
        return { sucesso: false, codigo: error.code || "UPLOAD_ERROR", mensagem: error.code === "PDF_PROTECTED" ? error.message : (error.message || "Falha no upload") };
      }
    })();
    jobs.push(job);
  });
  parser.on("error", error => next(error));
  parser.on("close", async () => {
    try {
      const items = await Promise.all(jobs);
      res.json({ enviados: items.filter(item => item.sucesso).length, ignorados: items.filter(item => item.ignored).length, comErro: items.filter(item => !item.sucesso && !item.ignored).length, arquivos: items });
    } catch (error) { next(error); }
  });
  req.pipe(parser);
});

app.get("/api/files/:id/content", async (req, res, next) => {
  try {
    const found = await findFile(req.params.id);
    if (!found) return error(res, 404, "FILE_NOT_FOUND", "Apostila nao encontrada");
    const content = await fsp.readFile(found.full);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${path.basename(found.full).replace(/["\r\n]/g, "_")}"`);
    res.setHeader("ETag", etag(content));
    res.setHeader("Accept-Ranges", "bytes");
    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) return error(res, 416, "INVALID_RANGE", "Range invalido");
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Number(match[2]) : content.length - 1;
      if (start > end || end >= content.length) return error(res, 416, "INVALID_RANGE", "Range invalido");
      res.status(206).setHeader("Content-Range", `bytes ${start}-${end}/${content.length}`);
      return res.send(content.subarray(start, end + 1));
    }
    res.send(content);
  } catch (e) { next(e); }
});

app.put("/api/files/:id/content", writeLimit, express.raw({ type: "application/pdf", limit: `${process.env.MAX_PDF_SIZE_MB || 200}mb` }), async (req, res, next) => {
  try {
    const found = await findFile(req.params.id);
    if (!found) return error(res, 404, "FILE_NOT_FOUND", "Apostila nao encontrada");
    const current = await fsp.readFile(found.full);
    const currentTag = etag(current);
    const ifMatch = req.headers["if-match"];
    if (!ifMatch || (!ifMatch.split(",").map(s => s.trim()).includes("*") && ifMatch.trim() !== currentTag)) {
      return error(res, 412, "CONFLICT", "O arquivo mudou desde que foi aberto");
    }
    if (!req.body || req.body.length < 5 || !req.body.subarray(0, 5).toString("ascii").startsWith("%PDF-")) {
      return error(res, 400, "INVALID_PDF", "Arquivo nao possui assinatura PDF valida");
    }
    try { await PDFDocument.load(req.body, { updateMetadata: false }); }
    catch (e) { return error(res, 400, "INVALID_PDF", "O PDF nao pode ser aberto"); }
    await copyBackup(ROOT, req.params.id, current);
    const temp = `${found.full}.${process.pid}.${Date.now()}.tmp`;
    const handle = await fsp.open(temp, "w", 0o600);
    try { await handle.writeFile(req.body); await handle.sync(); } finally { await handle.close(); }
    await fsp.rename(temp, found.full);
    const tag = etag(req.body);
    res.setHeader("ETag", tag);
    res.json({ ok: true, etag: tag });
  } catch (e) { if (e.type === "entity.too.large") return error(res, 413, "PDF_TOO_LARGE", "PDF excede o tamanho permitido"); next(e); }
});

app.get("/api/notebooks", async (req, res, next) => { try { res.json(await listNotebooks()); } catch (e) { next(e); } });

app.get("/api/notebooks/:id", async (req, res, next) => {
  try {
    const notebook = await getNotebook(req.params.id);
    if (!notebook) return error(res, 404, "NOTEBOOK_NOT_FOUND", "Caderno nao encontrado");
    res.json(notebook);
  } catch (e) { next(e); }
});

function sanitizeNotebook(body) {
  if (!body || typeof body !== "object") throw new Error("Caderno invalido");
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text, "utf8") > 12 * 1024 * 1024) throw new Error("Caderno excede o limite");
  if (body.paginas) for (const page of body.paginas) {
    if (typeof page.html === "string") {
      page.html = page.html
        .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
        .replace(/\son[a-z]+\s*=\s*(["']).*?\1/gi, "")
        .replace(/\son[a-z]+\s*=\s*[^\s>]*/gi, "")
        .replace(/<(?!\/?(b|strong|i|em|u|h1|h2|h3|p|div|br|ul|ol|li|span|blockquote|a|mark|canvas)(?:\s|>|\/))/gi, "<");
    }
  }
  return body;
}

app.post("/api/notebooks", writeLimit, async (req, res, next) => {
  try { const notebook = await putNotebook(randomId(), sanitizeNotebook({ ...newNotebook(req.body?.tipo || "livre", req.body?.arquivoId || null), titulo: req.body?.titulo || "Caderno sem titulo", pasta: req.body?.pasta || "" })); res.status(201).json(notebook); }
  catch (e) { next(e); }
});
function randomId() { return require("crypto").randomUUID(); }

app.put("/api/notebooks/:id", writeLimit, async (req, res, next) => {
  try {
    const notebook = await putNotebook(req.params.id, sanitizeNotebook(req.body));
    res.json(notebook);
  } catch (e) {
    if (e.code === "VERSION_CONFLICT") return res.status(409).json({ code: "VERSION_CONFLICT", message: "O caderno mudou em outro dispositivo", current: e.current });
    next(e);
  }
});

app.post("/api/notebooks/move", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const destination = String(req.body?.destino == null ? "" : req.body.destino);
    const results = [];
    for (const id of ids) {
      const notebook = await getNotebook(id);
      if (!notebook || notebook.tipo !== "livre") {
        results.push({ id, sucesso: false, codigo: "NOTEBOOK_NOT_FOUND", mensagem: "Caderno livre nao encontrado" });
        continue;
      }
      const updated = await putNotebook(id, { ...notebook, pasta: destination, versao: notebook.versao });
      results.push({ id, sucesso: true, movido: true, destino: updated.pasta });
    }
    res.json({ cadernos: results });
  } catch (e) { next(e); }
});

app.delete("/api/notebooks/:id", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const deleted = await deleteNotebook(req.params.id);
    if (!deleted) return error(res, 404, "NOTEBOOK_NOT_FOUND", "Caderno nao encontrado");
    res.status(204).end();
  } catch (e) { next(e); }
});

app.get("/api/notebooks/:id/export", async (req, res, next) => {
  try {
    const notebook = await getNotebook(req.params.id);
    if (!notebook) return error(res, 404, "NOTEBOOK_NOT_FOUND", "Caderno nao encontrado");
    const zip = new JSZip();
    const turndown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-" });
    let md = `# ${notebook.titulo}\n\n`;
    for (const page of notebook.paginas || []) {
      md += `## ${page.titulo}\n\n`;
      md += turndown.turndown(page.html || "") + "\n\n";
      for (const [qid, quadro] of Object.entries(page.quadros || {})) {
        md += `![Quadro ${qid}](assets/${qid}.svg)\n\n`;
        const traces = (quadro.tracos || []).map(t => {
          const pts = (t.points || []).map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
          return `<polyline points="${pts}" fill="none" stroke="${t.cor || "#202020"}" stroke-width="${t.largura || 2}" opacity="${t.tool === "highlight" ? 0.35 : 1}" stroke-linecap="round" stroke-linejoin="round"/>`;
        }).join("");
        zip.folder("assets").file(`${qid}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${quadro.altura || 180}" viewBox="0 0 800 ${quadro.altura || 180}"><rect width="100%" height="100%" fill="white"/>${traces}</svg>`);
      }
    }
    zip.file(`${notebook.titulo.replace(/[\\/:*?"<>|]/g, "_")}.md`, md);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(notebook.titulo)}.zip"`);
    res.send(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  } catch (e) { next(e); }
});

app.get("/api/files/:id/notebook", async (req, res, next) => {
  try {
    const found = await findFile(req.params.id);
    if (!found) return error(res, 404, "FILE_NOT_FOUND", "Apostila nao encontrada");
    const notebook = (await listNotebooks()).find(item => item.tipo === "apostila" && item.arquivoId === req.params.id);
    if (notebook) return res.json(notebook);
    if (await linkedNotebookWasDeleted(req.params.id)) return error(res, 404, "NOTEBOOK_DELETED", "O caderno desta apostila foi excluido");
    const created = newNotebook("apostila", req.params.id);
    await putNotebook(created.id, created);
    res.json(created);
  } catch (e) { next(e); }
});

app.post("/api/files/:id/notebook", writeLimit, async (req, res, next) => {
  if (!req.headers["x-requested-with"]) return error(res, 400, "MISSING_REQUEST_HEADER", "Cabecalho de seguranca ausente");
  try {
    const found = await findFile(req.params.id);
    if (!found) return error(res, 404, "FILE_NOT_FOUND", "Apostila nao encontrada");
    const existing = (await listNotebooks()).find(item => item.tipo === "apostila" && item.arquivoId === req.params.id);
    if (existing) return res.json(existing);
    await clearLinkedNotebookDeletion(req.params.id);
    const created = newNotebook("apostila", req.params.id);
    await putNotebook(created.id, created);
    res.status(201).json(created);
  } catch (e) { next(e); }
});

app.post("/api/files/:id/notebook/link", writeLimit, async (req, res, next) => {
  try {
    const registry = await loadRegistry();
    const target = Object.entries(registry.files).find(([, entry]) => entry.id === req.params.id);
    if (!target) return error(res, 404, "FILE_NOT_FOUND", "Apostila nao encontrada");
    const full = await safeRelative(req.body?.path);
    if (!full) return error(res, 400, "INVALID_LINK", "Caminho PDF invalido");
    const rel = path.relative(APOSTILAS, full).split(path.sep).join("/");
    const current = registry.files[target[0]];
    delete registry.files[target[0]];
    registry.files[rel] = current;
    await saveRegistry(registry);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.get("/api/search", async (req, res, next) => {
  try {
    const term = String(req.query.q || "").trim();
    if (!term) return res.json([]);
    const index = await readJson(path.join(ROOT, "indice-busca.json"), { notebooks: {} });
    const needle = term.toLocaleLowerCase("pt-BR");
    const results = [];
    for (const [id, item] of Object.entries(index.notebooks)) {
      for (const page of item.paginas) {
        const hay = `${item.titulo} ${page.titulo} ${page.text}`.toLocaleLowerCase("pt-BR");
        if (hay.includes(needle)) {
          const pos = page.text.toLocaleLowerCase("pt-BR").indexOf(needle);
          const start = pos >= 0 ? Math.max(0, pos - 40) : 0;
          const snippet = page.text.slice(start, start + 180);
          results.push({ notebookId: id, pageId: page.id, titulo: item.titulo, pagina: page.titulo, snippet });
        }
      }
    }
    res.json(results);
  } catch (e) { next(e); }
});

app.post("/api/search/rebuild", writeLimit, async (req, res, next) => {
  try { res.json(await rebuildSearchIndex()); } catch (e) { next(e); }
});

app.get("/api/files/:id/state", async (req, res, next) => {
  const file = path.join(ROOT, "estado", `${req.params.id}.json`);
  res.json(await readJson(file, { page: 1 }));
});
app.put("/api/files/:id/state", writeLimit, async (req, res, next) => {
  try {
    await ensureDir(path.join(ROOT, "estado"));
    await atomicWrite(path.join(ROOT, "estado", `${req.params.id}.json`), JSON.stringify({ page: Number(req.body.page) || 1 }, null, 2));
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.use(express.static(path.join(__dirname, "..", "public"), {
  setHeaders(res, file) {
    if (/\.(html|css|js)$/.test(file)) res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  }
}));
app.use((err, req, res, next) => {
  const status = err.status || (err.type === "entity.too.large" ? 413 : 500);
  if (status >= 500) console.error(JSON.stringify({ level: "error", message: err.message }));
  error(res, status, err.code || "INTERNAL_ERROR", status >= 500 ? "Erro interno" : err.message);
});

ensureDir(APOSTILAS).then(() => ensureDir(ROOT)).then(() => rebuildSearchIndex()).then(() => {
  if (require.main === module) app.listen(port, "0.0.0.0", () => console.log(JSON.stringify({ level: "info", message: "Leitor de Apostilas iniciado", port })));
});

module.exports = { app, port };
