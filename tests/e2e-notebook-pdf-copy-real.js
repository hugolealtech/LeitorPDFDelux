// Regressão: a cópia feita na camada de texto do pdf.js precisa chegar ao caderno
// com parágrafos, negrito, hifenização desfeita e data-page (o pdf.js interrompe o
// evento "copy" na camada de texto; o leitor o captura antes, na fase de captura).
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const fsp = require("node:fs").promises, net = require("node:net"), os = require("node:os"), path = require("node:path");

async function unusedPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function makePdf(file) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.TimesRoman), bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const page = doc.addPage([595, 842]);
  const lines = [
    [100, [["A análise do Poder Legislativo deve ser empreendida levando em conta a manifesta-", reg]]],
    [72, [["ção em âmbito federal, estadual, distrital e municipal.", reg]]],
    [100, [["Assim, vigora o ", reg], ["bicameralismo federativo", bold], [" no âmbito federal.", reg]]]
  ];
  let y = 760;
  for (const [startX, parts] of lines) {
    let x = startX;
    for (const [text, font] of parts) { page.drawText(text, { x, y, size: 12, font }); x += font.widthOfTextAtSize(text, 12); }
    y -= 21; // entrelinha larga, como nos livros
  }
  await fsp.writeFile(file, await doc.save());
}

async function main() {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "leitor-copy-"));
  const apostilasDir = path.join(base, "apostilas"), dataDir = path.join(base, "data");
  await fsp.mkdir(apostilasDir, { recursive: true }); await fsp.mkdir(dataDir, { recursive: true });
  await makePdf(path.join(apostilasDir, "copia.pdf"));
  const port = await unusedPort();
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilasDir, DATA_DIR: dataDir }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(url + "/health")).ok) break; } catch {} await new Promise(r => setTimeout(r, 50)); }
  const browser = await chromium.launch({ headless: true });
  try {
    const [file] = await (await fetch(url + "/api/files")).json();
    await fetch(`${url}/api/files/${file.id}/notebook`, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" } });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${url}/leitor.html?id=${file.id}`, { waitUntil: "load" });
    const frame = async pattern => { for (let i = 0; i < 200; i++) { const found = page.frame({ url: pattern }); if (found) return found; await page.waitForTimeout(100); } throw new Error("Iframe não carregou: " + pattern); };
    const pdf = await frame(/viewer\.html/);
    await pdf.waitForSelector('.page[data-page-number="1"] .textLayer span', { timeout: 20000 });
    await page.waitForTimeout(1000);
    const notebook = await frame(/caderno\.html/);
    await notebook.waitForSelector("#editor");
    const clip = await pdf.evaluate(() => {
      const spans = [...document.querySelectorAll('.page[data-page-number="1"] .textLayer span')].filter(s => s.textContent.trim() && !s.querySelector("span"));
      const range = document.createRange(), last = spans[spans.length - 1];
      range.setStart(spans[0].firstChild, 0); range.setEnd(last.firstChild, last.firstChild.length);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      const data = new DataTransfer();
      spans[0].dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      return { html: data.getData("text/html"), text: data.getData("text/plain") || getSelection().toString() };
    });
    if (!clip.html.includes('data-leitor-pdf="1"')) throw new Error("A cópia do PDF não gerou o HTML do leitor");
    await notebook.evaluate(({ html, text }) => {
      const editor = document.getElementById("editor"); editor.focus();
      const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      const data = new DataTransfer(); data.setData("text/plain", text); data.setData("text/html", html);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, clip);
    const result = await notebook.evaluate(() => {
      const ps = [...document.querySelectorAll("#editor > p")].filter(p => p.textContent.trim());
      return { count: ps.length, first: ps[0]?.textContent || "", pages: ps.map(p => p.dataset.page), strong: document.querySelector("#editor strong")?.textContent || "", align: ps[0] ? getComputedStyle(ps[0]).textAlign : "" };
    });
    if (result.count !== 2) throw new Error(`Esperava 2 parágrafos, obteve ${result.count}`);
    if (!result.first.includes("manifestação em")) throw new Error("Hifenização de fim de linha não foi desfeita");
    if (!result.pages.every(p => p === "1")) throw new Error("Parágrafos sem data-page");
    if (result.strong !== "bicameralismo federativo") throw new Error("Negrito do PDF não foi preservado");
    if (result.align !== "justify") throw new Error("Parágrafo colado não está justificado");
    console.log("E2E cópia real do PDF: ok");
  } finally {
    await browser.close(); server.kill();
    await fsp.rm(base, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exit(1); });
