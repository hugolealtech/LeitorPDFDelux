const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const fsp = fs.promises;
const os = require("os");
const path = require("path");
const { Readable } = require("stream");
const { PDFDocument } = require("pdf-lib");
const {
  normalizeName,
  normalizeFolder,
  processUploadedFile
} = require("../server/upload");

async function tempDirs(t) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "apostilas-upload-"));
  const apostilasDir = path.join(base, "apostilas");
  const dataDir = path.join(base, "data");
  await fsp.mkdir(apostilasDir, { recursive: true });
  await fsp.mkdir(dataDir, { recursive: true });
  t.after(async () => fsp.rm(base, { recursive: true, force: true }));
  return { base, apostilasDir, dataDir };
}

async function validPdfBuffer(text = "Teste") {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 300]);
  page.drawText(text);
  return Buffer.from(await pdf.save());
}

async function processBuffer(t, buffer, options = {}) {
  const dirs = await tempDirs(t);
  const result = await processUploadedFile({
    fileStream: Readable.from(buffer),
    originalName: options.name || "teste.pdf",
    apostilasDir: dirs.apostilasDir,
    dataDir: dirs.dataDir,
    folderParts: options.folderParts || [],
    policy: options.policy || "manter ambos",
    limitBytes: options.limitBytes || 200 * 1024 * 1024,
    minimumFreeBytes: 0,
    statfs: (_dir, callback) => callback(null, { bsize: 4096, bavail: 1000000 })
  });
  return { ...dirs, result };
}

test("normaliza nomes e subpastas", () => {
  assert.equal(normalizeName("../../Acentos ç.pdf"), "Acentos ç.pdf");
  assert.equal(normalizeName("..%2fx.pdf"), "x.pdf");
  assert.equal(normalizeName("nul.pdf"), "_nul.pdf");
  assert.deepEqual(normalizeFolder("nivel 1/sub"), ["nivel 1", "sub"]);
  assert.throws(() => normalizeFolder("../fora"), /Pasta de destino invalida/);
  assert.throws(() => normalizeFolder("/absoluta"), /Pasta de destino invalida/);
});

test("upload sucesso e duplicata em diretorios temporarios", async t => {
  const buffer = await validPdfBuffer("duplicado");
  const first = await processBuffer(t, buffer);
  assert.equal(first.result.sucesso, undefined);
  assert.equal(first.result.tamanho, buffer.length);
  assert.ok(first.result.id);
  const second = await processUploadedFile({
    fileStream: Readable.from(buffer),
    originalName: "outro.pdf",
    apostilasDir: first.apostilasDir,
    dataDir: first.dataDir,
    folderParts: [],
    policy: "manter ambos",
    limitBytes: 200 * 1024 * 1024,
    minimumFreeBytes: 0,
    statfs: (_dir, callback) => callback(null, { bsize: 4096, bavail: 1000000 })
  });
  assert.equal(second.duplicadoDe, "teste.pdf");
});

test("recusa assinatura nao PDF e acima do limite sem residuo", async t => {
  const dirs = await tempDirs(t);
  await assert.rejects(processUploadedFile({
    fileStream: Readable.from(Buffer.from("texto")),
    originalName: "falso.pdf",
    apostilasDir: dirs.apostilasDir,
    dataDir: dirs.dataDir,
    limitBytes: 200 * 1024 * 1024,
    minimumFreeBytes: 0,
    statfs: (_dir, callback) => callback(null, { bsize: 4096, bavail: 1000000 })
  }), error => error.code === "INVALID_PDF");
  await assert.rejects(processUploadedFile({
    fileStream: Readable.from(Buffer.alloc(1024)),
    originalName: "grande.pdf",
    apostilasDir: dirs.apostilasDir,
    dataDir: dirs.dataDir,
    limitBytes: 10,
    minimumFreeBytes: 0,
    statfs: (_dir, callback) => callback(null, { bsize: 4096, bavail: 1000000 })
  }), error => error.code === "PDF_TOO_LARGE");
  const leftovers = await fsp.readdir(dirs.apostilasDir);
  assert.equal(leftovers.length, 0);
});

test("modos manter ambos, substituir e ignorar", async t => {
  const buffer = await validPdfBuffer("conflito");
  const dirs = await tempDirs(t);
  const base = { apostilasDir: dirs.apostilasDir, dataDir: dirs.dataDir, folderParts: [], limitBytes: 200 * 1024 * 1024, minimumFreeBytes: 0,
    statfs: (_dir, callback) => callback(null, { bsize: 4096, bavail: 1000000 }) };
  await processUploadedFile({ ...base, fileStream: Readable.from(buffer), originalName: "mesmo.pdf", policy: "manter ambos" });
  const both = await processUploadedFile({ ...base, fileStream: Readable.from(buffer), originalName: "mesmo.pdf", policy: "manter ambos" });
  assert.equal(both.nomeFinal, "mesmo (2).pdf");
  await processUploadedFile({ ...base, fileStream: Readable.from(await validPdfBuffer("novo")), originalName: "mesmo.pdf", policy: "substituir" });
  const ignored = await processUploadedFile({ ...base, fileStream: Readable.from(await validPdfBuffer("ignorado")), originalName: "mesmo.pdf", policy: "ignorar" });
  assert.equal(ignored.ignored, true);
  assert.equal((await fsp.readdir(dirs.apostilasDir)).includes("mesmo.pdf"), true);
});

test("simula espaco insuficiente", async t => {
  const dirs = await tempDirs(t);
  await assert.rejects(processUploadedFile({
    fileStream: Readable.from(await validPdfBuffer()),
    originalName: "semespaco.pdf",
    apostilasDir: dirs.apostilasDir,
    dataDir: dirs.dataDir,
    minimumFreeBytes: 100,
    limitBytes: 200 * 1024 * 1024,
    statfs: (_dir, callback) => callback(null, { bsize: 1, bavail: 0 })
  }), error => error.code === "DISK_FULL");
});

test("POST upload aceita varios PDFs via multipart em diretorios temporarios", async t => {
  const dirs = await tempDirs(t);
  process.env.APOSTILAS_DIR = dirs.apostilasDir;
  process.env.DATA_DIR = dirs.dataDir;
  const { app } = require("../server/index");
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const form = new FormData();
  form.append("pasta", "teste");
  form.append("conflito", "manter ambos");
  form.append("files", new Blob([await validPdfBuffer("um")], { type: "application/pdf" }), "um.pdf");
  form.append("files", new Blob([await validPdfBuffer("dois")], { type: "application/pdf" }), "dois.pdf");
  const response = await fetch(`http://127.0.0.1:${port}/api/files/upload`, {
    method: "POST",
    headers: { "X-Requested-With": "XMLHttpRequest" },
    body: form
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.enviados, 2);
  assert.equal(body.arquivos.length, 2);
  const files = await fsp.readdir(path.join(dirs.apostilasDir, "teste"));
  assert.deepEqual(files.sort(), ["dois.pdf", "um.pdf"]);
});
