const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = fs.promises;
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument } = require("pdf-lib");

async function unusedPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForServer(port, processHandle) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (processHandle.exitCode !== null) throw new Error("Servidor terminou antes de iniciar");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch (error) {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Servidor nao iniciou");
}

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("compressao PDF valida, limite, fallback sem gs e isolamento", async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "compress-test-"));
  const apostilasDir = path.join(base, "apostilas");
  const dataDir = path.join(base, "data");
  await fsp.mkdir(apostilasDir, { recursive: true });
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.writeFile(path.join(dataDir, "registro.json"), JSON.stringify({ files: {}, discos: {} }));

  const port = await unusedPort();
  const server = spawn(process.execPath, ["server/index.js"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilasDir, DATA_DIR: dataDir, MAX_PDF_SIZE_MB: "1", PATH: "" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  await waitForServer(port, server);

  try {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 300]).drawText("PDF compactavel");
    const validBytes = Buffer.from(await pdf.save({ useObjectStreams: true }));

    const apostilasBefore = await fsp.readdir(apostilasDir);
    const registryBefore = hashFile(path.join(dataDir, "registro.json"));
    const registryStatBefore = (await fsp.stat(path.join(dataDir, "registro.json"))).mtimeMs;

    const valid = await fetch(`http://127.0.0.1:${port}/api/export/compress?nivel=equilibrado`, {
      method: "POST", headers: { "Content-Type": "application/pdf" }, body: validBytes
    });
    assert.equal(valid.status, 200);
    const validResult = Buffer.from(await valid.arrayBuffer());
    const originalSize = Number(valid.headers.get("x-original-size"));
    const compressedSize = Number(valid.headers.get("x-compressed-size"));
    assert.ok(compressedSize <= originalSize);
    assert.equal(validResult.length, compressedSize);
    assert.ok(valid.headers.get("x-compression-method") === "pdf-lib" || valid.headers.get("x-compression-method") === "original");
    const resultPdf = await PDFDocument.load(validResult);
    const originalPdf = await PDFDocument.load(validBytes);
    assert.equal(resultPdf.getPageCount(), originalPdf.getPageCount());

    const invalid = await fetch(`http://127.0.0.1:${port}/api/export/compress`, {
      method: "POST", headers: { "Content-Type": "application/pdf" }, body: Buffer.from("not-a-pdf")
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "INVALID_PDF");

    const oversized = Buffer.alloc(1024 * 1024 + 1, "x");
    oversized.write("%PDF-", 0, "ascii");
    const tooLarge = await fetch(`http://127.0.0.1:${port}/api/export/compress`, {
      method: "POST", headers: { "Content-Type": "application/pdf" }, body: oversized
    });
    assert.equal(tooLarge.status, 413);

    assert.deepEqual(await fsp.readdir(apostilasDir), apostilasBefore);
    assert.equal(hashFile(path.join(dataDir, "registro.json")), registryBefore);
    assert.equal((await fsp.stat(path.join(dataDir, "registro.json"))).mtimeMs, registryStatBefore);
  } finally {
    server.kill("SIGTERM");
    await fsp.rm(base, { recursive: true, force: true });
  }
});
