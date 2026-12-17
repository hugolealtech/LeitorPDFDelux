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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-callout-rich-pdf-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data");
  await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await getPort(), base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), boldFont = await pdf.embedFont(StandardFonts.HelveticaBold), italicFont = await pdf.embedFont(StandardFonts.HelveticaOblique);
    for (let i = 1; i <= 7; i++) {
      const pdfPage = pdf.addPage([612, 792]);
      pdfPage.drawText(`PDF page ${i}`, { x: 80, y: 700, size: 20, font });
      if (i === 1) {
        pdfPage.drawText("Bold copied", { x: 80, y: 660, size: 18, font: boldFont });
        pdfPage.drawText("Italic copied", { x: 80, y: 630, size: 18, font: italicFont });
      }
    }
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "callout-rich.pdf");
    const uploaded = await fetch(`${base}/api/files/upload`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const fileId = uploaded.arquivos[0].id;
    const notebook = await fetch(`${base}/api/files/${fileId}/notebook`).then(response => response.json());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(`${base}/leitor.html?id=${fileId}`, { waitUntil: "networkidle" });
    const pdfFrame = page.frameLocator("#pdf"), noteFrame = page.frameLocator("#notebook"), editor = noteFrame.locator("#editor");
    await editor.waitFor();
    const sourceSpan = pdfFrame.locator(".textLayer span").filter({ hasText: "Bold copied" }).first();
    const italicSpan = pdfFrame.locator(".textLayer span").filter({ hasText: "Italic copied" }).first();
    await sourceSpan.waitFor(); await page.waitForTimeout(500);
    const copiedHtml = await sourceSpan.evaluate(span => {
      const range = document.createRange(), selection = getSelection(); range.selectNodeContents(span);
      selection.removeAllRanges(); selection.addRange(range);
      const clipboard = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: clipboard }));
      return clipboard.getData("text/html");
    });
    const copiedItalicHtml = await italicSpan.evaluate(span => {
      const range = document.createRange(), selection = getSelection(); range.selectNodeContents(span);
      selection.removeAllRanges(); selection.addRange(range);
      const clipboard = new DataTransfer(); document.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: clipboard }));
      return clipboard.getData("text/html");
    });
    if (!copiedHtml.includes('data-leitor-pdf="1"') || !copiedHtml.includes('data-page="1"') || !copiedHtml.includes("<strong>Bold copied</strong>")) {
      const fontInfo = await pdfFrame.locator("body").evaluate(async () => { const app = PDFViewerApplication, p = await app.pdfDocument.getPage(1), c = await p.getTextContent(); return c.items.filter(item => item.str.includes("Bold")).map(item => { try { return [item.fontName, p.commonObjs.get(item.fontName)?.name]; } catch (e) { return [item.fontName, e.message]; } }); });
      throw new Error("A cópia do viewer não gerou HTML próprio com a página e negrito: " + copiedHtml + " / " + JSON.stringify(fontInfo));
    }
    if (!copiedItalicHtml.includes("<em>Italic copied</em>")) throw new Error("A cópia do viewer não preservou a fonte itálica: " + copiedItalicHtml);
    async function goToPdfPage(number) {
      await pdfFrame.locator("#pageNumber").fill(String(number));
      await pdfFrame.locator("#pageNumber").press("Enter");
      await page.waitForFunction(number => document.querySelector("#pdf").contentWindow.PDFViewerApplication?.page === number, number);
      await page.waitForTimeout(150);
    }

    await goToPdfPage(1);
    await editor.click();
    await noteFrame.locator('[data-obsidian-callout="quote"]').evaluate(button => button.click());
    const callout = editor.locator("blockquote.callout");
    await editor.pressSequentially("quote"); await editor.press("Enter"); await editor.press("Enter");
    const outside = await editor.evaluate(node => {
      const selection = getSelection(), callout = node.querySelector("blockquote.callout");
      return !!selection?.anchorNode && !callout.contains(selection.anchorNode);
    });
    if (!outside) throw new Error("Enter duas vezes não saiu do callout");
    await noteFrame.locator('[data-obsidian-callout="quote"]').evaluate(button => button.click());
    const escapeCallout = editor.locator("blockquote.callout").last();
    await editor.pressSequentially("sair com Escape"); await editor.press("Escape");
    if (await editor.evaluate(node => node.querySelectorAll("blockquote.callout").length && node.querySelector("blockquote.callout:last-of-type")?.contains(getSelection()?.anchorNode))) throw new Error("Escape não saiu do callout");
    await noteFrame.locator('[data-obsidian-callout="quote"]').evaluate(button => button.click());
    const buttonCallout = editor.locator("blockquote.callout").last();
    await editor.pressSequentially("sair com botão");
    await noteFrame.locator('[data-testid="sair-callout"]').evaluate(button => button.click());
    if (await buttonCallout.evaluate(node => node.contains(getSelection()?.anchorNode))) throw new Error("O botão Sair do quadro não saiu do callout");
    if (!await escapeCallout.count()) throw new Error("O callout de teste do Escape não foi criado");

    await noteFrame.locator("#addPage").evaluate(button => button.click());
    await goToPdfPage(3);
    await editor.click(); await noteFrame.locator('[data-obsidian-callout="quote"]').evaluate(button => button.click());
    const activeCallout = editor.locator("blockquote.callout").last();
    await editor.pressSequentially("texto pagina tres");
    await editor.press("Enter"); await goToPdfPage(7); await editor.pressSequentially("texto pagina sete");
    const innerPages = await activeCallout.locator("p[data-page]").evaluateAll(nodes => nodes.map(node => node.dataset.page));
    if (!innerPages.includes("3") || !innerPages.includes("7") || await activeCallout.getAttribute("data-page")) throw new Error("Metadados de páginas não foram gravados nos blocos internos: " + JSON.stringify(innerPages));
    if (await noteFrame.locator("#pageMargin .page-margin-button:not(.repeat)").count() < 2) throw new Error("As páginas internas do callout não aparecem na margem");

    await noteFrame.locator("#status").filter({ hasText: "Salvo" }).waitFor();
    let stored = await fetch(`${base}/api/notebooks/${notebook.id}`).then(response => response.json());
    stored.paginas[0].html = '<blockquote class="callout" data-callout="quote" data-page="5"><div class="callout-title">Título</div><p>x</p></blockquote>';
    await fetch(`${base}/api/notebooks/${notebook.id}`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(stored) });
    await page.goto(`${base}/caderno.html?id=${notebook.id}`, { waitUntil: "networkidle" });
    const migrated = await page.locator("#editor blockquote.callout").evaluate(node => ({ page: node.getAttribute("data-page"), p: node.querySelector("p")?.outerHTML }));
    if (migrated.page || !migrated.p?.includes('data-page="5"')) throw new Error("A página do callout antigo não migrou ao primeiro bloco interno: " + JSON.stringify(migrated));

    const richNotebook = await fetch(`${base}/api/notebooks`).then(response => response.json()).then(data => data.find(item => item.id === notebook.id));
    await page.goto(`${base}/caderno.html?id=${notebook.id}`, { waitUntil: "networkidle" });
    const standaloneEditor = page.locator("#editor");
    await standaloneEditor.click();
    await standaloneEditor.evaluate(node => {
      node.replaceChildren(); node.focus();
      const initial = document.createRange(); initial.selectNodeContents(node); initial.collapse(true);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(initial);
      const transfer = new DataTransfer();
      transfer.setData("text/plain", "primeiro\nsegundo");
      transfer.setData("text/html", '<div data-leitor-pdf="1"><p data-page="2">Primeiro <strong>negrito</strong></p><p data-page="4">Segundo</p></div>');
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
      node.dispatchEvent(event);
      if (!event.defaultPrevented) throw new Error("HTML próprio do PDF não foi interceptado");
    });
    const pasted = await standaloneEditor.evaluate(node => [...node.querySelectorAll(":scope > p")].map(p => ({ page: p.dataset.page, html: p.innerHTML })));
    if (pasted.length !== 2 || pasted[0].page !== "2" || !pasted[0].html.includes("<strong>negrito</strong>") || pasted[1].page !== "4") throw new Error("Colagem rica não preservou parágrafos, ênfase ou páginas: " + JSON.stringify(pasted));
    await standaloneEditor.evaluate(node => {
      const transfer = new DataTransfer(); transfer.setData("text/plain", "fim.\nNovo parágrafo"); transfer.setData("text/html", '<div class="textLayer"><span>fim.</span><span>Novo parágrafo</span></div>');
      node.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
    });
    const fallback = await standaloneEditor.locator(":scope > p").evaluateAll(nodes => nodes.map(p => p.textContent));
    if (!fallback.includes("fim.") || !fallback.includes("Novo parágrafo")) throw new Error("O fallback puro não separou a nova frase: " + JSON.stringify(fallback));
    const justify = await standaloneEditor.locator(":scope > p").first().evaluate(node => getComputedStyle(node).textAlign);
    if (justify !== "justify") throw new Error("O texto do caderno não está justificado: " + justify);
    if (!richNotebook) throw new Error("Caderno de teste ausente");
  } finally {
    await browser.close(); server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
