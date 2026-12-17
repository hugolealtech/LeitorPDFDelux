const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const JSZip = require("jszip");

async function portAvailable() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-auto-e2e-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data");
  await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await portAvailable(), base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const saveScript = await fetch(`${base}/pdfjs/custom/save-to-server.js`);
    if (!saveScript.headers.get("cache-control")?.includes("no-store")) throw new Error("O script de salvamento do PDF ainda pode ficar em cache");
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= 3; i++) pdf.addPage([612, 792]).drawText(`PDF page ${i}`, { x: 80, y: 700, size: 20, font });
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "automatic-page.pdf");
    const uploaded = await fetch(`${base}/api/files/upload`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const fileId = uploaded.arquivos[0].id;
    const notebook = await fetch(`${base}/api/files/${fileId}/notebook`).then(response => response.json());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(`${base}/leitor.html?id=${fileId}`, { waitUntil: "networkidle" });
    const pdfFrame = page.frameLocator("#pdf"), noteFrame = page.frameLocator("#notebook");
    await pdfFrame.locator("#pageNumber").waitFor();
    await noteFrame.locator("#editor").waitFor();
    if (await noteFrame.locator("#autoPage").getAttribute("aria-pressed") !== "true") throw new Error("Página automática não iniciou ligada");

    async function goToPdfPage(number) {
      await pdfFrame.locator("#pageNumber").fill(String(number));
      await pdfFrame.locator("#pageNumber").press("Enter");
      await page.waitForFunction(number => document.querySelector("#pdf").contentWindow.PDFViewerApplication?.page === number, number);
      await page.waitForTimeout(250);
    }
    const editor = noteFrame.locator("#editor");
    await goToPdfPage(1);
    await editor.click(); await editor.pressSequentially("Texto do primeiro bloco");
    await noteFrame.locator('.page-mark[data-page="1"]').waitFor();
    await goToPdfPage(3);
    await editor.press("End"); await editor.press("Enter"); await editor.pressSequentially("Texto do terceiro bloco");
    await noteFrame.locator('.page-mark[data-page="3"]').waitFor();
    if (await editor.locator(".page-auto").count() !== 2) throw new Error("Esperava dois blocos carimbados nas páginas 1 e 3");

    const firstMark = editor.locator('.page-auto[data-page="1"]');
    await firstMark.evaluate(mark => { const range = document.createRange(); range.selectNodeContents(mark.parentElement); range.collapse(false); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); });
    await editor.pressSequentially(" edição posterior");
    if (await editor.locator('.page-auto[data-page="1"]').count() !== 1) throw new Error("Editar o primeiro bloco alterou a página do selo original");
    const thirdMark = editor.locator('.page-auto[data-page="3"]');
    await thirdMark.evaluate(mark => { mark.dataset.pos = "123.5"; mark.dispatchEvent(new InputEvent("input", { bubbles: true })); });
    await goToPdfPage(1);
    await thirdMark.click();
    await page.waitForFunction(() => document.querySelector("#pdf").contentWindow.PDFViewerApplication?.page === 3);
    await goToPdfPage(1);
    await firstMark.click();
    await page.waitForFunction(() => document.querySelector("#notebook").contentDocument.querySelector("#status")?.textContent === "Salvo", undefined, { timeout: 10000 });
    await page.reload({ waitUntil: "networkidle" });
    const reloadedEditor = page.frameLocator("#notebook").locator("#editor");
    await reloadedEditor.locator('.page-auto[data-page="1"]').waitFor();
    await reloadedEditor.locator('.page-auto[data-page="3"]').waitFor();
    const stored = await fetch(`${base}/api/notebooks/${notebook.id}`).then(response => response.json());
    const storedHtml = stored.paginas[0].html;
    if (!storedHtml.includes('data-pos=') || storedHtml.includes('contenteditable=')) throw new Error("A sanitização não preservou data-pos ou persistiu contenteditable");
    const searchResults = await fetch(`${base}/api/search?q=${encodeURIComponent("p. 3")}`).then(response => response.json());
    if (!searchResults.some(item => item.notebookId === notebook.id && item.snippet.includes("p. 3"))) throw new Error("O selo não entrou no índice de busca");
    const exportResponse = await fetch(`${base}/api/notebooks/${notebook.id}/export`);
    const archive = await JSZip.loadAsync(await exportResponse.arrayBuffer());
    const markdown = await archive.file(`${notebook.titulo}.md`).async("string");
    if (!markdown.includes("p. 3")) throw new Error("O selo não entrou na exportação Markdown");
    await page.emulateMedia({ media: "print" });
    if (!await reloadedEditor.locator('.page-auto[data-page="3"]').isVisible()) throw new Error("O selo desapareceu na impressão");
    await page.emulateMedia({ media: "screen" });
    await page.locator("#mark").click();
    await reloadedEditor.locator('.page-mark:not(.page-auto)').waitFor();

    const automatic = page.frameLocator("#notebook");
    await goToPdfPage(2);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.mobile-toggle [data-view="caderno"]').click();
    if (await automatic.locator("#toolsToggle").getAttribute("aria-expanded") !== "true") await automatic.locator("#toolsToggle").click();
    await automatic.locator("#autoPage").click();
    if (await automatic.locator("#autoPage").getAttribute("aria-pressed") !== "false") throw new Error("Página automática não desligou");
    const edited = automatic.locator("#editor"); await edited.click(); await edited.press("Control+End"); await edited.press("Enter"); await edited.pressSequentially("Sem carimbo");
    await page.waitForTimeout(300);
    if (await edited.locator(".page-auto").count() !== 2) throw new Error("Novo bloco recebeu selo com página automática desligada");

    const freeNotebook = await fetch(`${base}/api/notebooks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tipo: "livre", titulo: "Caderno livre E2E" }) }).then(response => response.json());
    await page.goto(`${base}/caderno.html?id=${freeNotebook.id}`, { waitUntil: "networkidle" });
    if (await page.locator("#toolsToggle").getAttribute("aria-expanded") !== "true") await page.locator("#toolsToggle").click();
    const freeEditor = page.locator("#editor"); await freeEditor.click(); await freeEditor.pressSequentially("Texto livre");
    if (await page.locator(".page-auto").count()) throw new Error("Caderno livre recebeu selo automático");
    if (await page.locator("#autoPage").isEnabled()) throw new Error("Página automática ficou habilitada em caderno livre");
    await page.goto(`${base}/caderno.html?id=${notebook.id}`, { waitUntil: "networkidle" });
    await page.locator('.page-auto[data-page="3"]').click();
    await page.waitForURL(url => url.pathname === "/leitor.html" && url.searchParams.get("id") === fileId && url.searchParams.get("page") === "3");
    await page.waitForFunction(() => document.querySelector("#pdf").contentWindow.PDFViewerApplication?.page === 3, undefined, { timeout: 15000 });
    await browser.close();
  } finally {
    server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
