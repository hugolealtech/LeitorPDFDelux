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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-obsidian-e2e-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data");
  await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await getPort(), base = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/health")).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([612, 792]).drawText("Obsidian test", { x: 80, y: 700, size: 20, font });
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "Obsidian Source.pdf");
    const uploaded = await fetch(base + "/api/files/upload", { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const fileId = uploaded.arquivos[0].id;
    const notebook = await fetch(base + "/api/files/" + fileId + "/notebook").then(response => response.json());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(8000);
    await page.goto(base + "/leitor.html?id=" + fileId, { waitUntil: "networkidle" });
    const frame = page.frameLocator("#notebook"), editor = frame.locator("#editor");
    await editor.waitFor();
    await editor.click(); await editor.pressSequentially("Bloco um"); await editor.press("Enter"); await editor.pressSequentially("Bloco dois");
    await frame.locator("#obsidianCalloutTitle").evaluate(input => { input.value = "Revisar"; });
    await frame.locator("#obsidianCalloutFold").evaluate(button => button.click());
    await frame.locator("#obsidianCalloutFold").evaluate(button => button.click());
    await editor.evaluate(node => {
      const blocks = node.querySelectorAll(":scope > p"), selection = window.getSelection(), range = document.createRange();
      range.setStart(blocks[0].firstChild, 0); range.setEnd(blocks[1].firstChild, blocks[1].firstChild.length);
      selection.removeAllRanges(); selection.addRange(range);
    });
    await page.waitForTimeout(50);
    await frame.locator('[data-obsidian-callout="warning"]').evaluate(button => button.click());
    const warning = editor.locator('blockquote.callout[data-callout="warning"]');
    await warning.waitFor();
    if (await warning.locator(":scope > p").count() !== 2 || await warning.locator(".callout-title").innerText() !== "Revisar" || await warning.getAttribute("data-fold") !== "+") throw new Error("Callout warning não envolveu os dois blocos e o título");

    await frame.locator("#addPage").evaluate(button => button.click());
    await editor.click(); await editor.pressSequentially(">[!success] ");
    if (!await editor.locator('blockquote.callout[data-callout="success"]').count()) throw new Error("A sintaxe digitada não foi convertida: " + await editor.evaluate(node => node.innerHTML));
    await frame.locator("#addPage").evaluate(button => button.click());
    await editor.click(); await editor.pressSequentially(">[!");
    await frame.locator("#obsidianAutocomplete[aria-hidden=\"false\"]").waitFor();
    await editor.press("ArrowDown"); await editor.press("Enter");
    await editor.locator('blockquote.callout[data-callout="abstract"]').waitFor();

    await frame.locator("#addPage").evaluate(button => button.click());
    await editor.click(); await editor.pressSequentially("realce");
    await editor.evaluate(node => {
      const text = node.querySelector(":scope > p").firstChild, range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(text); selection.removeAllRanges(); selection.addRange(range);
    });
    await page.waitForTimeout(50);
    await frame.locator('[data-obsidian-inline="mark"]').evaluate(button => button.click());
    if (await editor.locator("mark").innerText() !== "realce") throw new Error("A marcação ==realce== não criou mark");
    await editor.press("End"); await editor.press("Enter"); await editor.pressSequentially("link");
    await editor.evaluate(node => { const p = node.querySelector(":scope > p:last-child"), range = document.createRange(), selection = window.getSelection(); range.selectNodeContents(p); selection.removeAllRanges(); selection.addRange(range); });
    await page.waitForTimeout(50);
    await frame.locator('[data-obsidian-inline="wikilink"]').evaluate(button => button.click());
    if (await editor.locator(".obsidian-wikilink").count() !== 1) throw new Error("A marcação [[link]] não criou um link Obsidian");
    await editor.press("End"); await editor.press("Enter"); await editor.pressSequentially("tag");
    await editor.evaluate(node => { const p = node.querySelector(":scope > p:last-child"), range = document.createRange(), selection = window.getSelection(); range.selectNodeContents(p); selection.removeAllRanges(); selection.addRange(range); });
    await page.waitForTimeout(50);
    await frame.locator('[data-obsidian-inline="tag"]').evaluate(button => button.click());
    if (await editor.locator(".obsidian-tag").innerText() !== "#tag") throw new Error("A marcação #tag não criou o rótulo");
    await editor.press("End"); await editor.press("Enter"); await editor.pressSequentially("codigo");
    await editor.evaluate(node => { const p = node.querySelector(":scope > p:last-child"), range = document.createRange(), selection = window.getSelection(); range.selectNodeContents(p); selection.removeAllRanges(); selection.addRange(range); });
    await page.waitForTimeout(50);
    await frame.locator('[data-obsidian-inline="code"]').evaluate(button => button.click());
    if (await editor.locator("code").innerText() !== "codigo") throw new Error("A marcação de código não criou code");
    await editor.press("End"); await editor.press("Enter"); await editor.pressSequentially("tarefa");
    await editor.evaluate(node => { const p = node.querySelector(":scope > p:last-child"), range = document.createRange(), selection = window.getSelection(); range.selectNodeContents(p); selection.removeAllRanges(); selection.addRange(range); });
    await page.waitForTimeout(50);
    await frame.locator('[data-obsidian-inline="task"]').evaluate(button => button.click());
    const checkbox = editor.locator(".obsidian-task input[type=checkbox]");
    await checkbox.check();
    await frame.locator("#status").filter({ hasText: "Salvo" }).waitFor();
    await page.reload({ waitUntil: "networkidle" });
    const persisted = page.frameLocator("#notebook");
    await persisted.locator('blockquote.callout[data-callout="warning"][data-fold="+"]').waitFor();
    await persisted.locator(".tabs .tab").nth(1).evaluate(button => button.click());
    await persisted.locator('blockquote.callout[data-callout="success"]').waitFor();
    await persisted.locator(".tabs .tab").nth(2).evaluate(button => button.click());
    await persisted.locator('blockquote.callout[data-callout="abstract"]').waitFor();
    await persisted.locator(".tabs .tab").nth(3).evaluate(button => button.click());
    if (!await persisted.locator(".obsidian-task input[type=checkbox]").isChecked()) throw new Error("O checkbox da tarefa não persistiu após recarregar");
    if (!await persisted.locator("mark").count() || !await persisted.locator(".obsidian-wikilink").count() || !await persisted.locator(".obsidian-tag").count() || !await persisted.locator("code").count()) throw new Error("Marcações inline não persistiram após recarregar");

    const stored = await fetch(base + "/api/notebooks/" + notebook.id).then(response => response.json());
    stored.paginas[0].html += '<p>&gt;[!quote] Citação convertida</p>';
    await fetch(base + "/api/notebooks/" + notebook.id, { method: "PUT", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(stored) });
    await page.goto(base + "/caderno.html?id=" + notebook.id, { waitUntil: "networkidle" });
    await page.locator("#convertObsidianSyntax").evaluate(button => button.click());
    await page.locator('blockquote.callout[data-callout="quote"] .callout-title').filter({ hasText: "Citação convertida" }).waitFor();
  } finally {
    await browser.close(); server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
