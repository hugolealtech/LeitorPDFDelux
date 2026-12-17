const { spawn, spawnSync } = require("node:child_process");
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument, StandardFonts } = require("pdf-lib");

async function unusedPort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}

async function main() {
  const gs = spawnSync("gs", ["-v"], { stdio: "ignore" });
  if (gs.error || gs.status !== 0) { process.stdout.write("E2E capas ignorado: Ghostscript não está disponível no PATH\n"); return; }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "shelf-covers-e2e-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data"); await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await unusedPort(), base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= 3; i++) pdf.addPage([360, 480]).drawText(`Capa ${i}`, { x: 40, y: 420, size: 30, font });
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "capa-real.pdf");
    const result = await fetch(`${base}/api/files/upload`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const id = result.arquivos[0].id, page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(base, { waitUntil: "networkidle" }); await page.click('[data-testid="modo-estante"]');
    const cover = page.locator(`.library-item[data-id="${id}"] .book-cover`), image = cover.locator("img");
    await image.waitFor({ state: "visible" });
    await page.waitForFunction(id => { const img = document.querySelector(`.library-item[data-id="${id}"] .book-cover img`); return img?.complete && img.naturalWidth > 0; }, id, { timeout: 15000 });
    const notCovered = await image.evaluate(img => { const box = img.getBoundingClientRect(); return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === img; });
    if (!notCovered) throw new Error("A imagem da capa está coberta por um elemento genérico");
    await page.locator(`.library-item[data-id="${id}"] .selection-hit-area`).click();
    if (!await page.locator("#moveSelected").isVisible()) throw new Error("Checkbox da capa não selecionou o PDF");
    await page.locator("#clearSelection").click();
    await page.click('[data-testid="modo-lista"]');
    const listImage = page.locator(`.library-item[data-id="${id}"] .list-cover img`);
    await listImage.waitFor({ state: "visible" });
    const thumbnailUrl = await listImage.getAttribute("src");
    if (!thumbnailUrl?.includes(`/api/files/${id}/thumbnail`)) throw new Error("Miniatura da lista usa uma rota inesperada");
    const hitArea = page.locator(`.library-item[data-id="${id}"] .selection-hit-area`), box = await hitArea.boundingBox(), visual = await hitArea.locator("span").boundingBox();
    if (box.width < 44 || box.height < 44 || visual.width > 20 || visual.height > 20) throw new Error("Área de toque ou tamanho visual do checkbox fora do esperado");
    await hitArea.click();
    if (!await page.locator("#selectionBar").isVisible().catch(() => false) && !await page.locator("#moveSelected").isVisible()) throw new Error("Seleção deixou de responder na lista");
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error(`Rolagem horizontal no modo lista em ${width}px`);
    }
    await browser.close();
  } finally { server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true }); }
}

main().catch(error => { console.error(error); process.exit(1); });
