const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const JSZip = require("jszip");

async function getPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-page-meta-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data");
  await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await getPort(), base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= 3; i++) pdf.addPage([612, 792]).drawText(`PDF page ${i}`, { x: 80, y: 700, size: 20, font });
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "page-meta.pdf");
    const uploaded = await fetch(`${base}/api/files/upload`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const fileId = uploaded.arquivos[0].id;
    const notebook = await fetch(`${base}/api/files/${fileId}/notebook`).then(response => response.json());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(`${base}/leitor.html?id=${fileId}`, { waitUntil: "networkidle" });
    const pdfFrame = page.frameLocator("#pdf"), noteFrame = page.frameLocator("#notebook");
    await pdfFrame.locator("#pageNumber").waitFor();
    const editor = noteFrame.locator("#editor");
    async function goToPdfPage(number) {
      await pdfFrame.locator("#pageNumber").fill(String(number));
      await pdfFrame.locator("#pageNumber").press("Enter");
      await page.waitForFunction(number => document.querySelector("#pdf").contentWindow.PDFViewerApplication?.page === number, number);
      await page.waitForTimeout(200);
    }
    await goToPdfPage(1);
    await editor.click(); await editor.pressSequentially("Bloco página um"); await editor.press("Enter");
    await page.waitForTimeout(100);
    await goToPdfPage(3);
    await editor.pressSequentially("Bloco página três");
    await noteFrame.locator('#editor [data-page="3"]').waitFor();
    const pageData = await editor.evaluate(node => ({ text: node.innerText, blocks: [...node.querySelectorAll("[data-page]")].map(block => [block.textContent.trim(), block.dataset.page]) }));
    if (/p\.\s*\d|https?:\/\//i.test(pageData.text)) throw new Error("A referência apareceu no texto editável");
    if (!pageData.blocks.some(([, n]) => n === "1") || !pageData.blocks.some(([, n]) => n === "3")) throw new Error("Os blocos das páginas 1 e 3 não receberam metadados");
    if (await editor.evaluate(node => [...node.querySelectorAll("p,div,h2,h3,li")].some(block => !block.textContent.trim() && block.hasAttribute("data-page")))) throw new Error("Um bloco vazio recebeu referência");
    const firstButtons = noteFrame.locator('#pageMargin .page-margin-button:not(.repeat)');
    await firstButtons.filter({ hasText: "p. 3" }).waitFor();
    await goToPdfPage(1);
    await firstButtons.filter({ hasText: "p. 3" }).click();
    await page.waitForFunction(() => document.querySelector("#pdf").contentWindow.PDFViewerApplication?.page === 3);

    await goToPdfPage(2);
    await noteFrame.locator("#addCanvas").evaluate(button => button.click());
    const canvasSeal = noteFrame.locator('.canvas-page-mark[data-page="2"]');
    await canvasSeal.waitFor();
    await goToPdfPage(1); await canvasSeal.click();
    await page.waitForFunction(() => document.querySelector("#pdf").contentWindow.PDFViewerApplication?.page === 2);
    await noteFrame.locator("#status").filter({ hasText: "Salvo" }).waitFor();

    let latest = await fetch(`${base}/api/notebooks/${notebook.id}`).then(response => response.json());
    latest.paginas[0].html = `<p><a class="page-mark page-auto" data-page="4" href="#">p. 4</a> texto migrado</p><p><a class="page-mark" data-page="2" href="#">Página 2</a></p>${latest.paginas[0].html}`;
    await fetch(`${base}/api/notebooks/${notebook.id}`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(latest) });
    await page.goto(`${base}/caderno.html?id=${notebook.id}`, { waitUntil: "networkidle" });
    const standaloneEditor = page.locator("#editor");
    await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Salvo", undefined, { timeout: 10000 });
    const migrated = await standaloneEditor.locator("p").first().evaluate(node => ({ html: node.outerHTML, text: node.innerText }));
    if (migrated.html.includes("page-auto") || migrated.html.includes("<a") || migrated.text !== "texto migrado" || !migrated.html.includes('data-page="4"')) throw new Error("O selo antigo não foi migrado sem perder texto ou posição");
    if (!await standaloneEditor.locator('.page-mark:not(.page-auto)').count()) throw new Error("O marcador manual Página N foi alterado");
    await page.waitForTimeout(1000);

    const exported = await fetch(`${base}/api/notebooks/${notebook.id}/export`);
    const zip = await JSZip.loadAsync(await exported.arrayBuffer());
    const markdown = await zip.file(`${notebook.titulo}.md`).async("string");
    if (markdown.includes("](http") || !markdown.includes("<!-- p. 3 -->")) throw new Error(`O ZIP não preservou os comentários de página de forma limpa: ${markdown}`);
    for (const pageNumber of [3, 4]) {
      const search = await fetch(`${base}/api/search?q=${encodeURIComponent(`p. ${pageNumber}`)}`).then(response => response.json());
      if (search.some(result => result.notebookId === notebook.id)) throw new Error(`A referência automática da página ${pageNumber} entrou no índice de busca`);
    }
  } finally {
    await browser.close(); server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
