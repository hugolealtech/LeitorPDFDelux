const waitForApp = () => new Promise(resolve => {
  if (window.PDFViewerApplication) return resolve(window.PDFViewerApplication);
  const timer = setInterval(() => {
    if (window.PDFViewerApplication) { clearInterval(timer); resolve(window.PDFViewerApplication); }
  }, 50);
});

let dirty = false;
let ifMatch = null;
let statusEl;
const copiedPageText = new Map();

function normalizedPdfText(value) { return String(value || "").replace(/\s+/g, " ").trim(); }

function selectedSpanText(span, range) {
  const fragment = range.cloneRange();
  const contents = document.createRange(); contents.selectNodeContents(span);
  if (fragment.compareBoundaryPoints(Range.START_TO_START, contents) < 0) fragment.setStart(contents.startContainer, contents.startOffset);
  if (fragment.compareBoundaryPoints(Range.END_TO_END, contents) > 0) fragment.setEnd(contents.endContainer, contents.endOffset);
  return fragment.toString();
}

function richCopyHtml(selection, app) {
  if (!selection?.rangeCount || !selection.toString().trim()) return "";
  const range = selection.getRangeAt(0);
  const spans = [...document.querySelectorAll(".page .textLayer span")].filter(span => {
    try { return range.intersectsNode(span); } catch { return false; }
  }).map(span => {
    const pageElement = span.closest(".page"), page = Number(pageElement?.dataset.pageNumber);
    const text = selectedSpanText(span, range).replace(/\s+/g, " ");
    if (!text.trim() || !Number.isInteger(page) || page < 1) return null;
    const rect = span.getBoundingClientRect(), cache = copiedPageText.get(page);
    const pageSpans = [...document.querySelectorAll(`.page[data-page-number="${page}"] .textLayer span`)];
    const font = cache?.fontBySpanIndex?.[pageSpans.indexOf(span)] || "";
    let markup = escapeHtml(text);
    if (/italic|oblique/i.test(font)) markup = `<em>${markup}</em>`;
    if (/bold|black|semibold|heavy/i.test(font)) markup = `<strong>${markup}</strong>`;
    return { page, text, markup, top: rect.top, left: rect.left, width: rect.width, height: rect.height || 1, charWidth: rect.width / Math.max(1, span.textContent.length) };
  }).filter(Boolean);
  if (!spans.length) return "";

  const lines = [];
  for (const span of spans) {
    let line = lines.find(item => item.page === span.page && Math.abs(item.top - span.top) <= 2);
    if (!line) { line = { page: span.page, top: span.top, height: span.height, parts: [] }; lines.push(line); }
    line.parts.push(span);
  }
  lines.forEach(line => line.parts.sort((a, b) => a.left - b.left));
  lines.sort((a, b) => a.page - b.page || a.top - b.top);
  const paragraphs = [];
  // Espaçamento típico entre linhas (mediana por página): livros com entrelinha larga
  // não podem ter cada linha tratada como parágrafo novo.
  const typicalGap = new Map();
  for (const page of new Set(lines.map(line => line.page))) {
    const pageLines = lines.filter(line => line.page === page);
    const gaps = pageLines.slice(1).map((line, index) => line.top - pageLines[index].top).filter(value => value > 0).sort((a, b) => a - b);
    typicalGap.set(page, gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0);
  }
  const leftMargin = new Map();
  for (const line of lines) leftMargin.set(line.page, Math.min(leftMargin.get(line.page) ?? Infinity, line.parts[0].left));
  let current = null, previous = null;
  for (const line of lines) {
    const first = line.parts[0];
    const avgCharWidth = line.parts.reduce((sum, part) => sum + part.charWidth * part.text.length, 0) / Math.max(1, line.parts.reduce((sum, part) => sum + part.text.length, 0));
    const gap = previous && previous.page === line.page ? line.top - previous.top : 0;
    const usualGap = typicalGap.get(line.page) || Math.max(previous?.height || 0, line.height) * 1.2;
    const indented = first.left - leftMargin.get(line.page) > 2 * avgCharWidth && (!previous || first.left - previous.startX > 2 * avgCharWidth);
    const newParagraph = !current || line.page !== current.page || (previous && (gap > usualGap * 1.35 || indented));
    const lineMarkup = line.parts.map((part, index) => {
      if (!index) return part.markup;
      const previousPart = line.parts[index - 1];
      const gap = part.left - (previousPart.left + previousPart.width);
      const needsSpace = !/\s$/.test(previousPart.text) && !/^\s/.test(part.text) && gap > 0.35 * Math.max(previousPart.charWidth, part.charWidth);
      return (needsSpace ? " " : "") + part.markup;
    }).join("");
    const lineText = line.parts.map(part => part.text).join("").trim();
    if (newParagraph) { current = { page: line.page, chunks: [], lastText: "" }; paragraphs.push(current); }
    else if (/\p{L}-$/u.test(current.lastText) && (/^(?:se|lo|la|los|las|lhe|lhes|me|te|nos|vos|o|a|os|as)(?![\p{L}])/u.test(lineText) || !/^\p{Ll}/u.test(lineText))) {
      // Enclítico ("diz-" + "se") ou composto ("Estados-" + "Membros"): mantém o hífen, sem espaço.
    } else if (/\p{L}-$/u.test(current.lastText) && /^\p{Ll}/u.test(lineText)) {
      // Hifenização de fim de linha ("manifesta-" + "ção") vira uma palavra só.
      const lastIndex = current.chunks.length - 1;
      current.chunks[lastIndex] = current.chunks[lastIndex].replace(/-(\s*(?:<\/(?:strong|em)>)*)\s*$/, "$1");
    } else current.chunks.push(" ");
    current.chunks.push(lineMarkup);
    current.lastText = lineText;
    line.startX = first.left;
    previous = line;
  }
  return paragraphs.map(paragraph => `<p data-page="${paragraph.page}">${paragraph.chunks.join("")}</p>`).join("");
}

function escapeHtml(value) {
  const node = document.createElement("span"); node.textContent = value; return node.innerHTML;
}

function createStatus() {
  statusEl = document.createElement("div");
  statusEl.style.cssText = "position:fixed;z-index:99999;right:12px;bottom:12px;padding:8px 12px;border-radius:6px;background:#172033;color:white;font:13px sans-serif";
  statusEl.textContent = "Pronto";
  document.body.append(statusEl);
}

async function saveToServer() {
  const app = window.PDFViewerApplication;
  if (!app?.pdfDocument) return;
  statusEl.textContent = "Salvando...";
  try {
    const bytes = await app.pdfDocument.saveDocument();
    const blob = new Blob([bytes], { type: "application/pdf" });
    const match = new URLSearchParams(location.search).get("file")?.match(/\/api\/files\/([^/]+)\/content/);
    if (!match) throw new Error("Identificador da apostila nao encontrado");
    const headers = { "Content-Type": "application/pdf" };
    if (ifMatch) headers["If-Match"] = ifMatch;
    const response = await fetch(`/api/files/${encodeURIComponent(match[1])}/content`, { method: "PUT", headers, body: blob });
    if (response.status === 412) {
      if (confirm("Conflito: o arquivo mudou no servidor. Recarregar a versao atual?")) location.reload();
      return;
    }
    if (!response.ok) throw new Error((await response.json()).message || "Falha ao salvar");
    const result = await response.json();
    ifMatch = result.etag;
    dirty = false;
    statusEl.textContent = `Salvo às ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
  } catch (error) {
    statusEl.textContent = `Erro: ${error.message}`;
  }
}

waitForApp().then(app => {
  createStatus();
  app.eventBus?.on("annotationeditorstateschanged", () => { dirty = true; });
  app.eventBus?.on("annotationeditorparamschanged", () => { dirty = true; });
  app.eventBus?.on("pagechanging", event => {
    const top = app.pdfViewer?._location?.top;
    window.parent?.postMessage({ type: "pageChanged", page: event.pageNumber, ...(Number.isFinite(top) ? { top } : {}) }, "*");
  });
  app.eventBus?.on("textlayerrendered", event => {
    const pageNumber = Number(event.pageNumber);
    if (!Number.isInteger(pageNumber) || !app.pdfDocument) return;
    app.pdfDocument.getPage(pageNumber).then(async pdfPage => {
      const content = await pdfPage.getTextContent();
      const spans = [...document.querySelectorAll(`.page[data-page-number="${pageNumber}"] .textLayer span`)];
      const textItems = content.items.filter(item => typeof item.str === "string");
      const entries = textItems.map(item => {
        let fontName = "";
        try { fontName = pdfPage.commonObjs.get(item.fontName)?.name || ""; } catch {}
        return { text: item.str, fontName };
      });
      const fontBySpanIndex = {};
      let cursor = 0, matched = 0;
      spans.forEach((span, index) => {
        const found = entries.slice(cursor).findIndex(entry => normalizedPdfText(entry.text) === normalizedPdfText(span.textContent));
        if (found < 0) return;
        cursor += found;
        fontBySpanIndex[index] = entries[cursor]?.fontName || "";
        cursor++;
        matched++;
      });
      if (matched) copiedPageText.set(pageNumber, { fontBySpanIndex });
      else copiedPageText.delete(pageNumber);
    }).catch(() => copiedPageText.delete(pageNumber));
  });
  // Fase de captura: a camada de texto do pdf.js interrompe o evento "copy" (stopEvent)
  // antes que ele chegue ao document; sem a captura, o caderno recebia só texto puro.
  document.addEventListener("copy", event => {
    if (!event.clipboardData) return;
    const selection = document.getSelection();
    let html = "";
    try { html = richCopyHtml(selection, app); } catch (error) { html = ""; }
    if (html) event.clipboardData.setData("text/html", `<div data-leitor-pdf="1">${html}</div>`);
    else if (selection?.toString().trim()) event.clipboardData.setData("text/html", `<div class="textLayer">${escapeHtml(selection.toString()).replace(/\n/g, "<br>")}</div>`);
  }, true);
  window.addEventListener("message", event => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== "goToPage" || !app.pdfViewer) return;
    const pageNumber = Number(event.data.page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) return;
    const top = Number(event.data.top);
    if (Number.isFinite(top) && typeof app.pdfViewer.scrollPageIntoView === "function") {
      app.pdfViewer.scrollPageIntoView({ pageNumber, destArray: [null, { name: "XYZ" }, null, top, null] });
    } else app.pdfViewer.currentPageNumber = pageNumber;
  });
  fetch(new URLSearchParams(location.search).get("file"), { method: "HEAD" })
    .catch(() => {});
  const currentUrl = new URLSearchParams(location.search).get("file");
  if (currentUrl) {
    const match = currentUrl.match(/\/api\/files\/([^/]+)\/content/);
    if (match) fetch(`/api/files/${encodeURIComponent(match[1])}/content`, { method: "GET" })
      .then(r => r.headers.get("etag") && (ifMatch = r.headers.get("etag")));
  }
  for (const id of ["downloadButton", "secondaryDownload"]) {
    document.getElementById(id)?.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); saveToServer(); }, true);
  }
  document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); saveToServer(); }
  });
  window.addEventListener("beforeunload", event => {
    if (dirty) { event.preventDefault(); event.returnValue = ""; }
  });
});
