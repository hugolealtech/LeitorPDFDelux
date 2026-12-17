const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { PDFDocument } = require("pdf-lib");
const { processUploadedFile } = require("../server/upload");

async function fixture(t) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "upload-compress-"));
  const apostilasDir = path.join(base, "apostilas"), dataDir = path.join(base, "data");
  await fsp.mkdir(apostilasDir); await fsp.mkdir(dataDir);
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const doc = await PDFDocument.create(); doc.addPage([300, 300]).drawText("Texto pesquisavel");
  const compact = Buffer.from(await doc.save());
  return { apostilasDir, dataDir, compact, original: Buffer.concat([compact, Buffer.alloc(4096, 32)]) };
}

function runUpload(f, bytes, compress) {
  return processUploadedFile({ fileStream: Readable.from(bytes), originalName: "upload.pdf", apostilasDir: f.apostilasDir, dataDir: f.dataDir, limitBytes: 10_000_000, minimumFreeBytes: 0, statfs: (_dir, cb) => cb(null, { bsize: 4096, bavail: 100_000 }), compress });
}

test("compressao opcional no upload preserva paginas, hash original e detecta reenvio", async t => {
  const f = await fixture(t);
  const first = await runUpload(f, f.original, { nivel: "leve", compressor: async () => f.compact });
  assert.ok(first.tamanhoFinal <= first.tamanhoOriginal);
  assert.equal(first.compactacao.metodo, "test");
  const entry = JSON.parse(await fsp.readFile(path.join(f.dataDir, "registro.json"), "utf8")).files["upload.pdf"];
  assert.equal(entry.sha256Original, require("node:crypto").createHash("sha256").update(f.original).digest("hex"));
  const second = await runUpload(f, f.original, { nivel: "leve", compressor: async () => f.compact });
  assert.equal(second.duplicadoDe, "upload.pdf");
  const saved = await PDFDocument.load(await fsp.readFile(path.join(f.apostilasDir, "upload.pdf")));
  assert.equal(saved.getPageCount(), 1);
});

test("falha na compressao conclui upload com o original", async t => {
  const f = await fixture(t);
  const result = await runUpload(f, f.original, { nivel: "maximo", compressor: async () => { throw new Error("simulada"); } });
  assert.equal(result.tamanho, f.original.length);
  assert.equal(result.compactacao.metodo, "original");
  assert.equal((await fsp.readFile(path.join(f.apostilasDir, "upload.pdf"))).length, f.original.length);
});

test("upload HTTP compactar=nao grava bytes identicos ao original", async t => {
  const f = await fixture(t);
  const old = { apostilas: process.env.APOSTILAS_DIR, data: process.env.DATA_DIR };
  process.env.APOSTILAS_DIR = f.apostilasDir; process.env.DATA_DIR = f.dataDir;
  const { app } = require("../server/index");
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); if (old.apostilas === undefined) delete process.env.APOSTILAS_DIR; else process.env.APOSTILAS_DIR = old.apostilas; if (old.data === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = old.data; });
  const form = new FormData(); form.append("pasta", ""); form.append("compactar", "nao"); form.append("files", new Blob([f.original], { type: "application/pdf" }), "http.pdf");
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/files/upload`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form });
  assert.equal(response.status, 200);
  const result = (await response.json()).arquivos[0];
  assert.equal(result.tamanhoOriginal, f.original.length);
  assert.equal(result.tamanhoFinal, f.original.length);
  assert.deepEqual(await fsp.readFile(path.join(f.apostilasDir, "http.pdf")), f.original);
});
