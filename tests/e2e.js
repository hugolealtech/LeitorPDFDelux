const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const net = require("node:net");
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
  const port = await unusedPort();
  const server = spawn(process.execPath, ["server/index.js"], { env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilasDir, DATA_DIR: dataDir }, stdio: "inherit" });
  await waitForServer(port, server);
  try {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
    const visual=await page.evaluate(()=>({
      background:getComputedStyle(document.body).backgroundColor,
      layout:getComputedStyle(document.querySelector(".library-layout")).display
    }));
    if(visual.background==="rgba(0, 0, 0, 0)"||visual.layout!=="flex")throw new Error("CSS da biblioteca nao foi aplicado");
    await page.click("#theme");
    let themeState = await page.evaluate(() => ({
      dark: document.documentElement.classList.contains("dark"),
      pressed: document.querySelector("#theme").getAttribute("aria-pressed"),
      background: getComputedStyle(document.body).backgroundColor
    }));
    if (!themeState.dark || themeState.pressed !== "true" || themeState.background !== "rgb(17, 24, 39)") {
      throw new Error("O tema escuro nao aplicou as cores");
    }
    await page.reload({ waitUntil: "networkidle" });
    if (!await page.evaluate(() => document.documentElement.classList.contains("dark"))) throw new Error("O tema escuro nao persistiu ao recarregar");
    await page.click("#theme");
    if (await page.evaluate(() => document.documentElement.classList.contains("dark"))) throw new Error("O botao nao voltou ao tema claro");
    await page.click("#newNotebook");
    await page.waitForLoadState("networkidle");
    await page.fill("#title", "Caderno E2E");
    await page.locator("#editor").fill("Termo pesquisavel");
    await page.click("#bookmarkPage");
    await page.locator("#editor").press("Control+A");
    await page.locator("#textColor").evaluate(input => { input.value = "#c026d3"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.click("#applyTextColor");
    await page.locator("#editor").press("Control+A");
    await page.locator("#highlightColor").evaluate(input => { input.value = "#fde68a"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.click("#applyHighlightColor");
    await page.click("#addPage");
    await page.locator("#editor").fill("Página criada por engano");
    page.once("dialog", dialog => dialog.accept());
    await page.locator("#tabs .tab-delete:not(:disabled)").last().click();
    await page.waitForFunction(() => document.querySelectorAll('#tabs [role="tab"]').length === 1);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Salvo");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Salvo");
    const notebookFeatures = await page.evaluate(() => ({
      text: document.querySelector("#editor").textContent,
      pages: document.querySelectorAll('#tabs [role="tab"]').length,
      marked: document.querySelector("#bookmarkPage").getAttribute("aria-pressed"),
      color: getComputedStyle(document.querySelector("#editor span")).color,
      highlight: getComputedStyle(document.querySelector("#editor span span")).backgroundColor
    }));
    if (!notebookFeatures.text.includes("Termo pesquisavel") || notebookFeatures.pages !== 1 || notebookFeatures.marked !== "true" || notebookFeatures.color !== "rgb(192, 38, 211)" || notebookFeatures.highlight !== "rgb(253, 230, 138)") {
      throw new Error("Os recursos 2.0 do caderno nao foram preservados ao recarregar");
    }
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.fill("#search", "pesquisavel");
    await page.waitForTimeout(300);
    if (!(await page.textContent("#results")).includes("Caderno E2E")) throw new Error("Busca E2E falhou");
    await page.waitForSelector('.library-item[data-kind="notebook"]');
    const freeNotebookId = await page.evaluate(async () => (await fetch("/api/notebooks").then(r => r.json())).find(notebook => notebook.titulo === "Caderno E2E").id);
    await seedBackup(dataDir, "cadernos-backups", freeNotebookId, "old-notebook.json");
    page.once("dialog", dialog => dialog.accept());
    await page.locator('.library-item[data-kind="notebook"] .delete-notebook').click();
    await page.waitForFunction(() => document.querySelector(".toast")?.textContent.includes("Caderno excluído permanentemente"));
    if ((await page.textContent("#libraryItems")).includes("Caderno E2E")) throw new Error("Caderno nao foi excluido da biblioteca");
    if (await pathExists(path.join(dataDir, "cadernos-backups", freeNotebookId))) throw new Error("Excluir um caderno preservou backups antigos");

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
    const linkedNotebook = await page.evaluate(async () => {
      const files = await fetch("/api/files").then(r => r.json());
      const file = files.find(item => item.name === "upload-um.pdf");
      const notebook = await fetch(`/api/files/${file.id}/notebook`).then(r => r.json());
      return { fileId: file.id, notebookId: notebook.id };
    });
    await page.click('[data-testid="criar-pasta-pdf-upload-um.pdf"]');
    await page.waitForSelector('.folder-button[data-folder="DIREITO CIVIL/upload-um"]');
    const treeParent = await page.locator('.folder-button[data-folder="DIREITO CIVIL/upload-um"]').evaluate(button =>
      button.closest(".folder-node").parentElement.closest(".folder-node")?.dataset.folderNode
    );
    if (treeParent !== "DIREITO CIVIL") throw new Error("As subpastas nao foram renderizadas como arvore");
    const grouped = await page.evaluate(async () => {
      const files = await fetch("/api/files").then(r => r.json());
      return files.find(item => item.name === "upload-um.pdf");
    });
    if (!grouped.hasNotebook || grouped.notebookId !== linkedNotebook.notebookId) throw new Error("O caderno deixou de acompanhar o PDF movido");
    const uploadDois = await page.evaluate(async () => (await fetch("/api/files").then(r => r.json())).find(item => item.name === "upload-dois.pdf").id);
    await page.evaluate(() => document.querySelector(".toast")?.remove());
    await page.locator(`[data-id="${uploadDois}"]`).dragTo(page.locator('.folder-button[data-folder="DIREITO CIVIL/upload-um"]'));
    await page.waitForFunction(() => document.querySelector(".toast")?.textContent.includes("arquivos movidos"));
    const dragged = await page.evaluate(async () => (await fetch("/api/files").then(r => r.json())).find(item => item.name === "upload-dois.pdf"));
    if (dragged.folder !== "DIREITO CIVIL/upload-um") throw new Error("Arraste para subpasta nao moveu o PDF");
    await page.locator('.folder-button[data-folder="DIREITO CIVIL/upload-um"]').click();
    page.once("dialog", dialog => dialog.accept("pasta-vazia"));
    await page.click("#newFolderButton");
    await page.waitForFunction(() => document.querySelector("#folders")?.textContent.includes("pasta-vazia"));
    const nestedFolderNode = page.locator('.folder-node[data-folder-node="DIREITO CIVIL/upload-um"]');
    await nestedFolderNode.locator(":scope > .folder-row > .folder-expand").click();
    await page.waitForFunction(() => document.querySelector('.folder-node[data-folder-node="DIREITO CIVIL/upload-um"] > .folder-children')?.hidden);
    await nestedFolderNode.locator(":scope > .folder-row > .folder-expand").click();
    await page.waitForFunction(() => !document.querySelector('.folder-node[data-folder-node="DIREITO CIVIL/upload-um"] > .folder-children')?.hidden);
    const emptyFolder = page.locator('[data-folder="DIREITO CIVIL/upload-um/pasta-vazia"]');
    await emptyFolder.locator("xpath=../..").locator(".folder-menu").click();
    await page.click("#folderDeleteButton");
    await page.waitForFunction(async () => !(await fetch("/api/folders").then(r => r.json())).includes("DIREITO CIVIL/upload-um/pasta-vazia"));
    await seedBackup(dataDir, "cadernos-backups", linkedNotebook.notebookId, "old-linked-notebook.json");
    page.once("dialog", dialog => dialog.accept());
    await page.locator('[data-testid="excluir-caderno-upload-um.pdf"]').click();
    await page.waitForFunction(async () => {
      const files = await fetch("/api/files").then(r => r.json());
      return !files.find(item => item.name === "upload-um.pdf").hasNotebook;
    });
    if (await pathExists(path.join(dataDir, "cadernos-backups", linkedNotebook.notebookId))) throw new Error("Excluir o caderno integrado preservou backups antigos");
    if (await pathExists(path.join(dataDir, "cadernos", `${linkedNotebook.notebookId}.json`))) {
      throw new Error("O arquivo fisico do caderno nao foi excluido");
    }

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
    const mobileName = await page.locator('.library-item[data-kind="pdf"]').first().evaluate(row => {
      const name = row.querySelector(".library-item-main strong");
      name.textContent = "ApostilaDeTesteComNomeMuitoLongo_".repeat(4) + ".pdf";
      const main = row.querySelector(".library-item-main");
      const actions = row.querySelector(".item-actions");
      return {
        width: name.getBoundingClientRect().width,
        height: name.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(name).lineHeight),
        actionsTop: actions.getBoundingClientRect().top,
        mainBottom: main.getBoundingClientRect().bottom
      };
    });
    if (mobileName.width < 120 || mobileName.height <= mobileName.lineHeight * 1.5 || mobileName.actionsTop < mobileName.mainBottom - 1) {
      throw new Error("O nome do PDF nao quebrou linhas nem ganhou espaco suficiente no celular");
    }
    const readerId=await page.evaluate(async()=>{const files=await fetch("/api/files").then(r=>r.json());return files.find(f=>f.name==="upload-um.pdf")?.id||""});
    if(readerId){
      await page.goto(`http://127.0.0.1:${port}/leitor.html?id=${readerId}`,{waitUntil:"networkidle"});
      const readerCss=await page.evaluate(()=>({layout:getComputedStyle(document.querySelector(".reader-layout")).display,notebook:getComputedStyle(document.querySelector(".notebook-pane")).backgroundColor,bottom:document.querySelector(".reader-layout").getBoundingClientRect().bottom,height:innerHeight}));
      if(readerCss.layout!=="flex"||readerCss.notebook==="rgba(0, 0, 0, 0)"||readerCss.bottom>readerCss.height+1)throw new Error("CSS ou altura do leitor incorretos no celular");
      await page.waitForSelector("#notebookEmpty:not([hidden])");
      await page.click("#createNotebook");
      await page.waitForFunction(() => document.querySelector("#notebook")?.src.includes("/caderno.html?id="));
      await page.waitForFunction(() => document.querySelector("#notebookEmpty")?.hidden);
      if (await page.locator("#notebookEmpty").isVisible()) throw new Error("Novo caderno nao foi aberto");
      await page.setViewportSize({width:3840,height:2160});
      const wide=await page.evaluate(()=>({notebook:document.querySelector(".notebook-pane").getBoundingClientRect().width,viewport:innerWidth,layout:document.querySelector(".reader-layout").getBoundingClientRect().width}));
      if(wide.layout<3800||wide.notebook>961)throw new Error("O leitor nao limitou o painel em monitor ultrawide");
    }
    if(readerId){
      await page.goto(`http://127.0.0.1:${port}/`);
      const linked=await page.evaluate(async id=>{
        const files=await fetch("/api/files").then(r=>r.json());
        return files.find(file=>file.id===id);
      },readerId);
      if(!linked?.hasNotebook)throw new Error("PDF nao exibiu o caderno depois da recriacao");
      const pdfPath = path.join(apostilasDir, ...linked.path.split("/"));
      const notebookPath = path.join(dataDir, "cadernos", `${linked.notebookId}.json`);
      await seedBackup(dataDir, "backups", readerId, "old-version.pdf");
      await seedBackup(dataDir, "cadernos-backups", linked.notebookId, "old-linked-notebook.json");
      page.once("dialog", dialog => dialog.accept());
      await page.locator('[data-testid="excluir-pdf-upload-um.pdf"]').click();
      await page.waitForFunction(async id=>{
        const files=await fetch("/api/files").then(r=>r.json());
        return !files.some(file=>file.id===id);
      },readerId);
      const notebooksAfterDelete=await page.evaluate(async()=>fetch("/api/notebooks").then(r=>r.json()));
      if(notebooksAfterDelete.some(notebook=>notebook.arquivoId===readerId))throw new Error("Caderno vinculado nao foi excluido junto com o PDF");
      if (await pathExists(path.join(dataDir, "backups", readerId))) throw new Error("Excluir o PDF preservou backups antigos");
      if (await pathExists(path.join(dataDir, "cadernos-backups", linked.notebookId))) throw new Error("Excluir o PDF preservou backups do caderno vinculado");
      if (await pathExists(pdfPath)) throw new Error("O arquivo fisico do PDF nao foi excluido");
      if (await pathExists(notebookPath)) throw new Error("O arquivo fisico do caderno integrado nao foi excluido");
    }
    const orphan = await page.evaluate(async base64 => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const form = new FormData();
      form.append("pasta", "");
      form.append("conflito", "manter ambos");
      form.append("files", new File([bytes], "orphan-test.pdf", { type: "application/pdf" }));
      const response = await fetch("/api/files/upload", { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form });
      return (await response.json()).arquivos?.[0];
    }, pdfBytes.toString("base64"));
    if (!orphan?.sucesso || !orphan.id) throw new Error("Upload do PDF de teste para registro órfao falhou");
    await fsp.unlink(path.join(apostilasDir, orphan.nomeFinal));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(async id => (await fetch("/api/files").then(r => r.json())).some(file => file.id === id && file.orphan), orphan.id);
    const orphanRow = page.locator(`[data-id="${orphan.id}"]`);
    if (!(await orphanRow.textContent()).includes("Arquivo ausente no servidor") || await orphanRow.locator("a").count()) {
      throw new Error("O PDF órfao nao foi identificado como ausente");
    }
    page.once("dialog", dialog => dialog.accept());
    await page.locator('[data-testid="excluir-pdf-orphan-test.pdf"]').click();
    await page.waitForFunction(async id => !(await fetch("/api/files").then(r => r.json())).some(file => file.id === id), orphan.id);
    const registry = JSON.parse(await fsp.readFile(path.join(dataDir, "registro.json"), "utf8"));
    const orphanEntries = Object.entries(registry.files).filter(([, file]) => file.id === orphan.id);
    if (orphanEntries.length) throw new Error(`Registro órfao do PDF de teste nao foi removido: ${JSON.stringify(orphanEntries)}`);
    await browser.close();
  } finally {
    server.kill("SIGTERM");
    await fsp.rm(base, { recursive: true, force: true });
  }
  console.log("E2E basico e upload passaram");
}

async function seedBackup(dataDir, directory, id, fileName) {
  const dir = path.join(dataDir, directory, id);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, fileName), "historical backup fixture");
}

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function unusedPort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(port, server) {
  let lastError;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (server.exitCode !== null) throw new Error(`Servidor E2E terminou com codigo ${server.exitCode}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Servidor E2E nao iniciou no prazo esperado${lastError ? `: ${lastError.message}` : ""}`);
}
