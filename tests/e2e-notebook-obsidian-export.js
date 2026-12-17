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
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-obsidian-export-"));
  const apostilas = path.join(tmp, "apostilas"), data = path.join(tmp, "data");
  await fs.mkdir(apostilas); await fs.mkdir(data);
  const port = await getPort(), base = "http://127.0.0.1:" + port;
  const server = spawn(process.execPath, ["server/index.js"], { cwd: path.resolve(__dirname, ".."), env: { ...process.env, PORT: String(port), APOSTILAS_DIR: apostilas, DATA_DIR: data, COMPRESS_ON_UPLOAD: "false" }, stdio: "ignore" });
  const browser = await chromium.launch({ headless: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/health")).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= 3; i++) pdf.addPage([612, 792]).drawText("PDF page " + i, { x: 80, y: 700, size: 20, font });
    const form = new FormData(); form.append("compactar", "nao"); form.append("files", new Blob([Buffer.from(await pdf.save())], { type: "application/pdf" }), "Obsidian Export.pdf");
    const uploaded = await fetch(base + "/api/files/upload", { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest" }, body: form }).then(response => response.json());
    const fileId = uploaded.arquivos[0].id;
    const notebook = await fetch(base + "/api/files/" + fileId + "/notebook").then(response => response.json());
    const quadId = "test-drawing";
    notebook.titulo = "Obsidian Export";
    notebook.paginas[0].titulo = "Primeira aba";
    notebook.paginas[0].html = [
      '<blockquote class="callout" data-callout="warning" data-fold="-"><div class="callout-title" data-icon="⚠">Atenção</div><p>linha do aviso um</p><p>linha do aviso dois</p><blockquote class="callout" data-callout="note" data-fold=""><div class="callout-title">Interno</div><p>texto interno</p></blockquote></blockquote>',
      '<p data-page="3">referência três</p><p data-page="3">mesma página</p><p data-page="4">referência quatro</p>',
      '<p><mark>realce</mark> <span style="background-color: rgb(167, 243, 208)">fundo</span> <span style="color: rgb(255, 0, 0)">cor sem estilo</span></p>',
      '<p><a href="#Link" class="obsidian-wikilink" data-wikilink="Link">Link</a> <span class="obsidian-tag" data-tag="#tag">#tag</span> <code>codigo</code></p>',
      '<p class="obsidian-task"><input type="checkbox" data-task="true" checked><span>Comprar</span></p>',
      '<p><a href="#" class="page-mark" data-page="2">Página 2</a></p>'
    ].join("");
    notebook.paginas[0].quadros = { [quadId]: { altura: 180, pagina: 3, tracos: [{ tool: "pen", cor: "#111111", largura: 2, points: [{ x: 1, y: 1 }, { x: 4, y: 5 }] }] } };
    notebook.paginas.push({ id: "second-page", titulo: "Segunda aba", html: "", quadros: {} });
    const save = await fetch(base + "/api/notebooks/" + notebook.id, { method: "PUT", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify(notebook) });
    if (!save.ok) throw new Error("Não foi possível preparar o caderno do teste de exportação");

    const response = await fetch(base + "/api/notebooks/" + notebook.id + "/export/obsidian");
    if (!response.ok) throw new Error("A rota Obsidian respondeu " + response.status);
    const archive = await JSZip.loadAsync(await response.arrayBuffer());
    const markdown = await archive.file("Obsidian Export.md").async("string");
    const expected = [
      "title: \"Obsidian Export\"", 'source: "[[Obsidian Export.pdf]]"', "tags: [caderno-apostila]",
      "## Primeira aba", "## Segunda aba", "> [!warning]- Atenção", "> linha do aviso um", "> linha do aviso dois",
      "> > [!note] Interno", "> > texto interno", "[[Obsidian Export.pdf#page=3|p. 3]]",
      "[[Obsidian Export.pdf#page=4|p. 4]]", "[[Obsidian Export.pdf#page=2|Página 2]]",
      "==realce==", "==fundo==", "[[Link]]", "#tag", "- [x] Comprar", "![[assets/" + quadId + ".svg]]"
    ];
    for (const piece of expected) if (!markdown.includes(piece)) throw new Error("Falta no Markdown Obsidian: " + piece + "\n" + markdown);
    if ((markdown.match(/\[\[Obsidian Export\.pdf#page=3\|p\. 3\]\]/g) || []).length !== 2) throw new Error("As referências do bloco e do quadro da página 3 não foram emitidas corretamente: " + markdown);
    if (markdown.includes("](http") || markdown.includes("color:")) throw new Error("A exportação deixou link HTTP ou estilo de cor literal");
    const svg = await archive.file("assets/" + quadId + ".svg").async("string");
    if (!svg.includes("<svg") || !svg.includes("<polyline")) throw new Error("O quadro não foi exportado como SVG");

    const withoutReferences = await fetch(base + "/api/notebooks/" + notebook.id + "/export/obsidian?references=0");
    const noRefArchive = await JSZip.loadAsync(await withoutReferences.arrayBuffer());
    const noRefMarkdown = await noRefArchive.file("Obsidian Export.md").async("string");
    if (noRefMarkdown.includes("#page=")) throw new Error("A opção sem referências ainda exportou links de página");

    const oldResponse = await fetch(base + "/api/notebooks/" + notebook.id + "/export");
    const oldArchive = await JSZip.loadAsync(await oldResponse.arrayBuffer());
    const oldMarkdown = await oldArchive.file("Obsidian Export.md").async("string");
    if (!oldMarkdown.includes("![Quadro " + quadId + "](assets/" + quadId + ".svg)") || oldMarkdown.includes("![[assets/")) throw new Error("O exportador ZIP atual foi alterado pelo exportador Obsidian");
    if (await oldArchive.file("assets/" + quadId + ".svg").async("string") !== svg) throw new Error("O SVG do ZIP atual divergiu do asset reutilizado no export Obsidian");

    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.goto(base + "/caderno.html?id=" + notebook.id, { waitUntil: "networkidle" });
    if (await page.locator("#exportObsidian").getAttribute("data-testid") !== "exportar-obsidian") throw new Error("O botão Exportar Obsidian não está disponível");
  } finally {
    await browser.close(); server.kill("SIGTERM"); await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });
