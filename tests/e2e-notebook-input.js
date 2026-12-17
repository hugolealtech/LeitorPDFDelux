const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument, StandardFonts } = require("pdf-lib");

async function getPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-input-e2e-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data");
  await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await getPort(), base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([612, 792]).drawText("Input page", { x: 80, y: 700, size: 20, font });
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "input-page.pdf");
    const uploaded = await fetch(`${base}/api/files/upload`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const fileId = uploaded.arquivos[0].id;
    const notebook = await fetch(`${base}/api/files/${fileId}/notebook`).then(response => response.json());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(`${base}/leitor.html?id=${fileId}`, { waitUntil: "networkidle" });
    const noteFrame = page.frameLocator("#notebook"), editor = noteFrame.locator("#editor");
    await editor.waitFor();
    await editor.click();
    await editor.pressSequentially("dfdfadfad");
    await editor.press("Enter");
    await editor.pressSequentially("abc");
    const paragraphs = editor.locator(":scope > p");
    await page.waitForFunction(() => {
      const frame = document.querySelector("#notebook")?.contentDocument;
      return frame?.querySelectorAll("#editor > p").length === 2;
    });
    const blocks = await paragraphs.evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, page: node.dataset.page, background: getComputedStyle(node).backgroundColor })));
    if (blocks.length !== 2 || blocks[0].text !== "dfdfadfad" || blocks[1].text !== "abc") throw new Error(`Digitação criou blocos incorretos: ${JSON.stringify(blocks)}`);
    if (blocks.some(block => !block.page)) throw new Error("Um dos parágrafos ficou sem data-page");
    if (blocks.some(block => block.background !== "rgba(0, 0, 0, 0)")) throw new Error(`O fundo do bloco carimbado não é transparente: ${JSON.stringify(blocks)}`);
    if (await noteFrame.locator("#pageMargin .page-margin-button:not(.repeat)").count() !== 1) throw new Error("A margem não mostrou um único selo para a sequência");

    await noteFrame.locator("#status").filter({ hasText: "Salvo" }).waitFor();
    await page.reload({ waitUntil: "networkidle" });
    const reloaded = page.frameLocator("#notebook").locator("#editor > p");
    await reloaded.nth(1).waitFor();
    const saved = await reloaded.evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, page: node.dataset.page })));
    if (saved.length !== 2 || saved[0].text !== "dfdfadfad" || saved[1].text !== "abc" || saved.some(block => !block.page)) throw new Error(`O conteúdo não sobreviveu à recarga: ${JSON.stringify(saved)}`);

    const stored = await fetch(`${base}/api/notebooks/${notebook.id}`).then(response => response.json());
    stored.paginas[0].html = [..."dfdfadfad"].map(char => `<p data-page="1">${char}</p>`).join("");
    await fetch(`${base}/api/notebooks/${notebook.id}`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(stored) });
    await page.goto(`${base}/caderno.html?id=${notebook.id}`, { waitUntil: "networkidle" });
    const mergedEditor = page.locator("#editor");
    await page.waitForFunction(() => document.querySelectorAll("#editor > p").length === 1);
    await page.waitForTimeout(1000);
    const merged = await mergedEditor.locator(":scope > p").evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, page: node.dataset.page })));
    if (merged.length !== 1 || merged[0].text !== "dfdfadfad" || merged[0].page !== "1") throw new Error(`Os blocos antigos de um caractere não foram fundidos: ${JSON.stringify(merged)}`);
    const savedAfterMerge = await fetch(`${base}/api/notebooks/${notebook.id}`).then(response => response.json());
    if ((savedAfterMerge.paginas[0].html.match(/<p\b/g) || []).length !== 1) throw new Error("A fusão dos blocos não foi salva");
  } finally {
    await browser.close(); server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
