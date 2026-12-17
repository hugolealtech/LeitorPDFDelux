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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-pdf-paste-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data");
  await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await getPort(), base = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/health")).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([612, 792]).drawText("Paste test", { x: 80, y: 700, size: 20, font });
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "paste-test.pdf");
    const uploaded = await fetch(base + "/api/files/upload", { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const fileId = uploaded.arquivos[0].id;
    const notebook = await fetch(base + "/api/files/" + fileId + "/notebook").then(response => response.json());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(base + "/leitor.html?id=" + fileId, { waitUntil: "networkidle" });
    const noteFrame = page.frameLocator("#notebook"), editor = noteFrame.locator("#editor");
    await editor.waitFor();
    await editor.click();
    const pasteResult = await editor.evaluate(node => {
      const transfer = new DataTransfer();
      transfer.setData("text/plain", "Esta é a primei-\nra linha do parágrafo\ncontinua\n\nSegundo parágrafo\ncom texto");
      transfer.setData("text/html", '<div class="textLayer"><span>Esta é a primei-</span><span>ra linha do parágrafo</span></div>');
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    });
    if (!pasteResult) throw new Error("A colagem do textLayer não foi interceptada");
    const paragraphs = await editor.locator(":scope > p").evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, page: node.dataset.page, pos: node.dataset.pos })));
    if (paragraphs.length !== 2 || paragraphs[0].text !== "Esta é a primeira linha do parágrafo continua" || paragraphs[1].text !== "Segundo parágrafo com texto") throw new Error("As linhas do PDF não refluiram corretamente: " + JSON.stringify(paragraphs));
    if (paragraphs.some(block => block.page !== "1")) throw new Error("Os parágrafos colados não receberam data-page da página atual");
    if (await noteFrame.locator("#pageMargin .page-margin-button:not(.repeat)").count() !== 1) throw new Error("A margem não agrupou a referência repetida da colagem");

    await editor.evaluate(node => {
      node.replaceChildren();
      node.focus();
      const transfer = new DataTransfer();
      transfer.setData("text/plain", "linha A\nlinha B");
      transfer.setData("text/html", '<div class="textLayer"><span>linha A</span><span>linha B</span></div>');
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, shiftKey: true, bubbles: true }));
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    });
    const plain = await editor.locator(":scope > p").evaluateAll(nodes => nodes.map(node => node.textContent));
    if (plain.length !== 1 || plain[0] !== "linha A\nlinha B") throw new Error("Ctrl+Shift+V aplicou refluxo automático: " + JSON.stringify(plain));

    await noteFrame.locator("#status").filter({ hasText: "Salvo" }).waitFor();
    const stored = await fetch(base + "/api/notebooks/" + notebook.id).then(response => response.json());
    if (!stored.paginas[0].html.includes("data-page=")) throw new Error("A referência da colagem não foi salva");
  } finally {
    await browser.close(); server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
