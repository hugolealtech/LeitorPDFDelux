const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const fsp = require("node:fs").promises;
const os = require("node:os");
const path = require("node:path");
const { PDFDocument } = require("pdf-lib");

main().catch(error => { console.error(error); process.exit(1); });
async function main() {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "leitor-e2e-"));
  const apostilasDir = path.join(base, "apostilas");
  const dataDir = path.join(base, "data");
  await fsp.mkdir(apostilasDir, { recursive: true });
  await fsp.mkdir(dataDir, { recursive: true });
  const port = 8096;
  const server = spawn(process.execPath, ["server/index.js"], { env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilasDir, DATA_DIR: dataDir }, stdio: "inherit" });
  await new Promise(r => setTimeout(r, 1200));
  try {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
    const visual=await page.evaluate(()=>({
      background:getComputedStyle(document.body).backgroundColor,
      layout:getComputedStyle(document.querySelector(".library-layout")).display
    }));
    if(visual.background==="rgba(0, 0, 0, 0)"||visual.layout!=="flex")throw new Error("CSS da biblioteca nao foi aplicado");
    await page.click("#newNotebook");
    await page.waitForLoadState("networkidle");
    await page.fill("#title", "Caderno E2E");
    await page.locator("#editor").fill("Termo pesquisavel");
    await page.waitForTimeout(1200);
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.fill("#search", "pesquisavel");
    await page.waitForTimeout(300);
    if (!(await page.textContent("#results")).includes("Caderno E2E")) throw new Error("Busca E2E falhou");

    const pdf = await PDFDocument.create();
    pdf.addPage([300, 300]).drawText("Upload E2E");
    const pdfBytes = Buffer.from(await pdf.save());
    await page.setInputFiles("#pdfInput", [
      { name: "upload-um.pdf", mimeType: "application/pdf", buffer: pdfBytes },
      { name: "upload-dois.pdf", mimeType: "application/pdf", buffer: pdfBytes }
    ]);
    await page.waitForFunction(() => document.querySelector("#uploadSummary")?.textContent.includes("2 enviado"));
    await page.waitForFunction(() => document.querySelector("#libraryItems")?.textContent.includes("upload-um.pdf"));
    if (!(await page.textContent("#libraryItems")).includes("upload-um.pdf")) throw new Error("Lista nao atualizou apos upload");

    await page.evaluate(base64 => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], "solto.pdf", { type: "application/pdf" }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
    }, pdfBytes.toString("base64"));
    await page.waitForFunction(() => document.querySelector("#uploadSummary")?.textContent.includes("3 enviado"));

    await page.setInputFiles("#pdfInput", { name: "arquivo.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
    await page.waitForFunction(() => document.querySelector("#uploadSummary")?.textContent.includes("com erro"));

    await page.click("#importDisciplinesButton");
    await page.setInputFiles("#disciplineFile", "tests/fixtures/disciplinas-exemplo.json");
    await page.waitForSelector('[data-testid="previa-disciplinas"]');
    await page.click("#importConfirm");
    await page.waitForFunction(() => document.querySelector("#folders")?.textContent.includes("DIREITO CIVIL"));

    const checkbox=page.locator('[data-testid^="item-upload-um.pdf"] input[type="checkbox"]').first();
    await checkbox.check();
    await page.click("#moveSelected");
    await page.selectOption("#moveDestination", "DIREITO CIVIL");
    await page.click("#moveConfirm");
    await page.waitForFunction(() => document.querySelector(".toast")?.textContent.includes("arquivos movidos"));

    await page.focus("#librarySplitter");
    await page.keyboard.press("ArrowRight");
    const splitWidth=await page.evaluate(()=>document.getElementById("folderColumn").getBoundingClientRect().width);
    if(splitWidth<200)throw new Error("Divisoria nao operou por teclado");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "networkidle"});
    await page.click("#mobileFolders");
    await page.waitForSelector("#folderColumn.open");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    if (overflow) throw new Error("Rolagem horizontal no celular");
    const readerId=await page.evaluate(async()=>{const files=await fetch("/api/files").then(r=>r.json());return files.find(f=>f.name==="upload-um.pdf")?.id||""});
    if(readerId){
      await page.goto(`http://127.0.0.1:${port}/leitor.html?id=${readerId}`,{waitUntil:"networkidle"});
      const readerCss=await page.evaluate(()=>({layout:getComputedStyle(document.querySelector(".reader-layout")).display,notebook:getComputedStyle(document.querySelector(".notebook-pane")).backgroundColor,bottom:document.querySelector(".reader-layout").getBoundingClientRect().bottom,height:innerHeight}));
      if(readerCss.layout!=="flex"||readerCss.notebook==="rgba(0, 0, 0, 0)"||readerCss.bottom>readerCss.height+1)throw new Error("CSS ou altura do leitor incorretos no celular");
      await page.setViewportSize({width:3840,height:2160});
      const wide=await page.evaluate(()=>({notebook:document.querySelector(".notebook-pane").getBoundingClientRect().width,viewport:innerWidth,layout:document.querySelector(".reader-layout").getBoundingClientRect().width}));
      if(wide.layout<3800||wide.notebook>961)throw new Error("O leitor nao limitou o painel em monitor ultrawide");
    }
    await browser.close();
  } finally {
    server.kill("SIGTERM");
    await fsp.rm(base, { recursive: true, force: true });
  }
  console.log("E2E basico e upload passaram");
}
