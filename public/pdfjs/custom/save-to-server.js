const waitForApp = () => new Promise(resolve => {
  if (window.PDFViewerApplication) return resolve(window.PDFViewerApplication);
  const timer = setInterval(() => {
    if (window.PDFViewerApplication) { clearInterval(timer); resolve(window.PDFViewerApplication); }
  }, 50);
});

let dirty = false;
let ifMatch = null;
let statusEl;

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
