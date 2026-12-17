const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const fsp = require("node:fs").promises;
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

async function waitForServer(port, server) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error("Servidor terminou antes de iniciar");
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return; } catch (error) {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Servidor nao iniciou");
}

async function main() {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "leitor-ui-e2e-"));
  const apostilasDir = path.join(base, "apostilas");
  const dataDir = path.join(base, "data");
  await fsp.mkdir(apostilasDir, { recursive: true });
  await fsp.mkdir(dataDir, { recursive: true });
  const port = await unusedPort();
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilasDir, DATA_DIR: dataDir }, stdio: "inherit" });
  await waitForServer(port, server);

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });

    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width === 768 ? 1024 : width === 1440 ? 900 : width === 360 ? 640 : 844 });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (overflow) throw new Error(`Rolagem horizontal na biblioteca em ${width}px`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });

    const pdf = await PDFDocument.create();
    pdf.addPage([300, 300]).drawText("Export E2E");
    const pdfBytes = Buffer.from(await pdf.save());
    await page.setInputFiles("#pdfInput", { name: "teste-export.pdf", mimeType: "application/pdf", buffer: pdfBytes });
    await page.waitForFunction(() => document.querySelector("#libraryItems")?.textContent.includes("teste-export.pdf"));

    const fileId = await page.evaluate(async () => (await fetch("/api/files").then(r => r.json())).find(file => file.name === "teste-export.pdf")?.id);
    await page.goto(`http://127.0.0.1:${port}/leitor.html?id=${fileId}`, { waitUntil: "networkidle" });
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width === 768 ? 1024 : width === 1440 ? 900 : width === 360 ? 640 : 844 });
      await page.waitForTimeout(50);
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error(`Rolagem horizontal no leitor em ${width}px`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`http://127.0.0.1:${port}/leitor.html?id=${fileId}`, { waitUntil: "networkidle" });
    await page.click('.mobile-toggle [data-view="pdf"]');
    await page.click('.mobile-toggle [data-view="caderno"]');
    await page.click('.mobile-toggle [data-view="ambos"]');
    await page.reload({ waitUntil: "networkidle" });
    if (await page.getAttribute('.mobile-toggle [data-view="ambos"]', "aria-pressed") !== "true") throw new Error("Alternador móvel nao persistiu");

    await page.evaluate(() => localStorage.setItem("libraryTheme", "dark"));
    await page.reload({ waitUntil: "networkidle" });
    if (!await page.evaluate(() => document.documentElement.classList.contains("dark"))) throw new Error("Tema escuro nao aplicado no leitor");

    await page.waitForTimeout(300);
    const downloadPromise = page.waitForEvent("download", { timeout: 15000 }).catch(() => null);
    await page.click("#exportPdf");
    const download = await downloadPromise;
    if (!download) throw new Error("Exportar PDF nao iniciou download");
    const downloadPath = await download.path();
    if (!downloadPath || (await fsp.stat(downloadPath)).size <= 0) throw new Error("Arquivo compactado vazio");

    const notebook = await page.evaluate(async () => {
      const response = await fetch("/api/notebooks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ titulo: "Caderno UI E2E", tipo: "livre" }) });
      return response.json();
    });
    await page.goto(`http://127.0.0.1:${port}/caderno.html?id=${notebook.id}`, { waitUntil: "networkidle" });
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width === 768 ? 1024 : width === 1440 ? 900 : width === 360 ? 640 : 844 });
      await page.waitForTimeout(50);
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error(`Rolagem horizontal no caderno em ${width}px`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "networkidle" });
    if (await page.locator("#toolsToggle").isVisible()) await page.click("#toolsToggle");
    const requiredButtons = ["#title", "#blockStyle", "#textColor", "#applyTextColor", "#highlightColor", "#applyHighlightColor", "#removeHighlight", "#bookmarkPage", "#addPage", "#addCanvas", "#print", "#export"];
    for (const selector of requiredButtons) {
      if (!await page.locator(selector).count()) throw new Error(`Botao ausente no caderno: ${selector}`);
      if (!await page.locator(selector).isEnabled()) throw new Error(`Botao desabilitado no caderno: ${selector}`);
    }
    if (!await page.evaluate(() => document.documentElement.classList.contains("dark"))) throw new Error("Tema escuro nao aplicado no caderno");
  } finally {
    await browser.close();
    server.kill("SIGTERM");
    await fsp.rm(base, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
