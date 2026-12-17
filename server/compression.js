const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { PDFDocument } = require("pdf-lib");

let ghostscriptAvailableCache;
let compressionActive = false;
const compressionQueue = [];

function ghostscriptAvailable() {
  if (ghostscriptAvailableCache !== undefined) return ghostscriptAvailableCache;
  try { ghostscriptAvailableCache = spawnSync("gs", ["-v"], { stdio: "ignore", timeout: 5000 }).status === 0; }
  catch (error) { ghostscriptAvailableCache = false; }
  return ghostscriptAvailableCache;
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
  const args = ["-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.6", `-dPDFSETTINGS=${profiles[nivel] || profiles.equilibrado}`, "-dSAFER", "-dNOPAUSE", "-dBATCH", "-dQUIET", "-dDetectDuplicateImages=true", "-dCompressFonts=true", "-dSubsetFonts=true", `-sOutputFile=${outputPath}`, inputPath];
  return new Promise((resolve, reject) => {
    const child = spawn("gs", args, { stdio: "ignore", timeout: 120_000 });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error("Ghostscript falhou")); });
  });
}

async function compressPdfBuffer(buffer, { nivel = "equilibrado", compressor = null } = {}) {
  const input = Buffer.from(buffer);
  if (input.length < 5 || input.subarray(0, 5).toString("ascii") !== "%PDF-") throw Object.assign(new Error("Arquivo nao possui assinatura PDF valida"), { code: "INVALID_PDF_SIGNATURE" });
  let original;
  try { original = await PDFDocument.load(input, { updateMetadata: false }); }
  catch (cause) { throw Object.assign(new Error("O PDF nao pode ser aberto", { cause }), { code: "INVALID_PDF" }); }
  const pageCount = original.getPageCount();
  const safeLevel = ["leve", "equilibrado", "maximo"].includes(String(nivel)) ? String(nivel) : "equilibrado";
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "leitor-pdf-"));
  try {
    const inputPath = path.join(tempDir, "original.pdf");
    const ghostscriptPath = path.join(tempDir, "ghostscript.pdf");
    await fsp.writeFile(inputPath, input, { mode: 0o600 });
    const candidates = [];
    await runCompressionQueue(async () => {
      if (compressor) {
        const bytes = Buffer.from(await compressor(input, { nivel: safeLevel }));
        candidates.push({ method: "test", bytes });
      } else {
      if (ghostscriptAvailable()) {
        try { await ghostscriptCompress(inputPath, ghostscriptPath, safeLevel); candidates.push({ method: "ghostscript", bytes: await fsp.readFile(ghostscriptPath) }); } catch (failure) {}
      }
      try { const loaded = await PDFDocument.load(input, { updateMetadata: false }); candidates.push({ method: "pdf-lib", bytes: Buffer.from(await loaded.save({ useObjectStreams: true })) }); } catch (failure) {}
      }
    });
    let selected = { method: "original", bytes: input };
    for (const candidate of candidates) {
      if (candidate.bytes.length >= selected.bytes.length) continue;
      try { const validated = await PDFDocument.load(candidate.bytes, { updateMetadata: false }); if (validated.getPageCount() === pageCount) selected = candidate; } catch (failure) {}
    }
    return { ...selected, originalSize: input.length, pageCount };
  } finally { await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {}); }
}

module.exports = { compressPdfBuffer, ghostscriptAvailable, runCompressionQueue };
