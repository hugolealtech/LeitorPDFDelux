let notebook, currentPage, timer, saving = false, savePending = false, savedRange = null, currentPdfPage = null;
const params = new URLSearchParams(location.search);
const id = params.get("id");
const editor = document.getElementById("editor");
const tabs = document.getElementById("tabs");
const statusEl = document.getElementById("status");
const pageMargin = document.getElementById("pageMargin");
const allowedTags = ["b", "strong", "i", "em", "u", "h1", "h2", "h3", "p", "div", "br", "ul", "ol", "li", "span", "blockquote", "a", "mark", "canvas"];
const allowedAttributes = ["href", "style", "data-page", "data-pos", "class", "title"];
const autoPageButton = document.getElementById("autoPage");
let autoPageEnabled = localStorage.getItem("notebookAutomaticPage") !== "false";

function updateStatusChip() {
  const text = statusEl?.textContent || "";
  const state = text === "Salvando…" ? "saving" : text === "Erro ao salvar" || text === "Conflito de edição" ? "error" : "saved";
  statusEl?.setAttribute("data-state", state);
}

const toolbar = document.querySelector(".toolbar");
const toolsToggle = document.getElementById("toolsToggle");
if (toolbar && toolsToggle) {
  let expanded = localStorage.getItem("notebookToolsExpanded") === "true";
  function applyToolsExpanded(value) {
    expanded = value;
    toolbar.classList.toggle("collapsed", !expanded);
    toolsToggle.setAttribute("aria-expanded", String(expanded));
    toolsToggle.textContent = expanded ? "Ferramentas ▴" : "Ferramentas ▾";
    localStorage.setItem("notebookToolsExpanded", String(expanded));
  }
  applyToolsExpanded(expanded);
  toolsToggle.addEventListener("click", () => applyToolsExpanded(!expanded));
}
if (statusEl) {
  updateStatusChip();
  new MutationObserver(updateStatusChip).observe(statusEl, { childList: true, characterData: true, subtree: true });
}

async function api(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: "Erro na operação" }));
    const error = new Error(body.message || "Erro na operação");
    error.code = body.code;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

async function load() {
  try {
    document.execCommand("defaultParagraphSeparator", false, "p");
    notebook = await api("/api/notebooks/" + encodeURIComponent(id));
    if (!Array.isArray(notebook.paginas) || !notebook.paginas.length) notebook.paginas = [createPage()];
    const wanted = params.get("page");
    currentPage = notebook.paginas.find(page => page.id === wanted) || notebook.paginas[0];
    render();
    statusEl.textContent = "Salvo";
    statusEl.title = "";
  } catch (error) {
    statusEl.textContent = "Falha ao carregar";
    statusEl.title = error.message;
    editor.textContent = "Não foi possível carregar este caderno.";
    editor.contentEditable = "false";
  }
}

function createPage() {
  return {
    id: crypto.randomUUID(),
    titulo: "Página " + ((notebook?.paginas?.length || 0) + 1),
    html: "",
    quadros: {},
    marcada: false
  };
}

function escapeHtml(value) {
  const element = document.createElement("span");
  element.textContent = value || "";
  return element.innerHTML;
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function renderTabs() {
  tabs.innerHTML = notebook.paginas.map(page => `
    <span class="page-tab ${page === currentPage ? "active" : ""}" role="presentation">
      <button class="tab" data-page="${escapeAttr(page.id)}" id="tab-${escapeAttr(page.id)}" type="button" role="tab" aria-selected="${page === currentPage}" aria-controls="editor">
        ${page.marcada ? '<span aria-label="Marcada">★ </span>' : ""}${escapeHtml(page.titulo)}
      </button>
      <button class="tab-delete" data-delete-page="${escapeAttr(page.id)}" type="button" aria-label="Excluir página ${escapeAttr(page.titulo)}" title="Excluir esta página" ${notebook.paginas.length === 1 ? "disabled" : ""}>×</button>
    </span>`).join("");
  const bookmark = document.getElementById("bookmarkPage");
  bookmark.setAttribute("aria-pressed", currentPage.marcada === true ? "true" : "false");
  bookmark.textContent = currentPage.marcada ? "★ Página marcada" : "☆ Marcar página";
  if (autoPageButton) {
    autoPageButton.disabled = notebook.tipo !== "apostila";
    autoPageButton.setAttribute("aria-pressed", String(autoPageEnabled));
    autoPageButton.title = notebook.tipo === "apostila" ? "Carimbar automaticamente novos blocos com a página atual do PDF" : "Disponível nos cadernos vinculados a apostilas";
  }
}

function render() {
  document.getElementById("title").value = notebook.titulo;
  document.title = `${notebook.titulo} · Caderno 2.0`;
  renderTabs();
  savedRange = null;
  editor.innerHTML = DOMPurify.sanitize(currentPage.html || "", {
    ALLOWED_TAGS: allowedTags,
    ALLOWED_ATTR: allowedAttributes
  });
  const migrated = migrateLegacyAutomaticMarks();
  const mergedBugBlocks = mergeRepeatedSingleCharacterBlocks();
  editor.querySelectorAll(".page-mark").forEach(mark => {
    mark.contentEditable = "false";
    const page = Number(mark.dataset.page);
    if (Number.isInteger(page) && page > 0) mark.title = `Ir para a página ${page} do PDF`;
  });
  Object.entries(currentPage.quadros || {}).forEach(([quadId, quadro]) => insertCanvas(quadId, quadro));
  requestPageMarginLayout();
  if (migrated || mergedBugBlocks) schedule();
}

function findEditableBlock(node) {
  if (!node || !editor.contains(node)) return null;
  let element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  while (element && element !== editor) {
    if (/^(P|LI|H2|H3)$/.test(element.tagName)) return element;
    if (element.tagName === "DIV" && (element.parentElement === editor || element.parentElement?.tagName === "UL" || element.parentElement?.tagName === "OL")) return element;
    element = element.parentElement;
  }
  return null;
}

function isEditorBlock(node) {
  return node?.nodeType === Node.ELEMENT_NODE && /^(P|DIV|H1|H2|H3|UL|OL|BLOCKQUOTE)$/.test(node.tagName);
}

function wrapInlineRun(nodes, selection) {
  if (!nodes.length) return;
  const first = nodes[0], last = nodes[nodes.length - 1];
  const parent = first.parentNode;
  if (parent !== editor) return;
  const startIndex = [...editor.childNodes].indexOf(first);
  const anchorAtEditor = selection?.anchorNode === editor;
  const anchorOffset = anchorAtEditor ? selection.anchorOffset : -1;
  const includesAnchorBoundary = anchorAtEditor && anchorOffset >= startIndex && anchorOffset <= startIndex + nodes.length;
  const paragraph = document.createElement("p");
  editor.insertBefore(paragraph, first);
  nodes.forEach(node => paragraph.append(node));
  if (includesAnchorBoundary) {
    selection.collapse(paragraph, Math.max(0, Math.min(nodes.length, anchorOffset - startIndex)));
  } else if (selection?.anchorNode && paragraph.contains(selection.anchorNode)) {
    // Moving the original text/inline nodes preserves their existing caret offset.
  }
  return { paragraph, last };
}

function wrapInlineChildrenAtCaret() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) return null;
  let top = selection.anchorNode === editor
    ? editor.childNodes[Math.min(selection.anchorOffset, editor.childNodes.length - 1)] || editor.childNodes[editor.childNodes.length - 1]
    : selection.anchorNode;
  while (top?.parentNode !== editor && top?.parentNode) top = top.parentNode;
  if (!top || isEditorBlock(top)) return null;
  const children = [...editor.childNodes], index = children.indexOf(top);
  if (index < 0) return null;
  let start = index, end = index + 1;
  while (start > 0 && !isEditorBlock(children[start - 1])) start--;
  while (end < children.length && !isEditorBlock(children[end])) end++;
  return wrapInlineRun(children.slice(start, end), selection)?.paragraph || null;
}

function wrapAllInlineChildren() {
  const selection = window.getSelection();
  const selectedNode = selection?.rangeCount && editor.contains(selection.anchorNode)
    ? selection.anchorNode === editor
      ? editor.childNodes[Math.min(selection.anchorOffset, editor.childNodes.length - 1)] || editor.childNodes[editor.childNodes.length - 1]
      : selection.anchorNode
    : null;
  let activeParagraph = null;
  let run = [];
  const flush = () => {
    if (!run.length) return;
    if (selectedNode && run.some(node => node === selectedNode || node.contains?.(selectedNode))) {
      activeParagraph = wrapInlineRun(run, selection)?.paragraph || activeParagraph;
    } else {
      wrapInlineRun(run, null);
    }
    run = [];
  };
  [...editor.childNodes].forEach(node => {
    if (isEditorBlock(node)) flush();
    else run.push(node);
  });
  flush();
  return activeParagraph;
}

function mergeRepeatedSingleCharacterBlocks() {
  let changed = false;
  let block = editor.firstElementChild;
  while (block) {
    const page = block.dataset.page;
    if (!page || !isEditorBlock(block) || [...block.textContent].length !== 1) {
      block = block.nextElementSibling;
      continue;
    }
    const run = [block];
    let next = block.nextElementSibling;
    while (next && next.dataset.page === page && isEditorBlock(next) && [...next.textContent].length === 1) {
      run.push(next);
      next = next.nextElementSibling;
    }
    if (run.length < 2) {
      block = next;
      continue;
    }
    const merged = document.createElement("p");
    merged.dataset.page = page;
    if (block.dataset.pos !== undefined) merged.dataset.pos = block.dataset.pos;
    if (block.className) merged.className = block.className;
    editor.insertBefore(merged, block);
    run.forEach(part => { while (part.firstChild) merged.append(part.firstChild); part.remove(); });
    changed = true;
    block = next;
  }
  return changed;
}

function trimLeadingWhitespace(node) {
  if (node?.nodeType !== Node.TEXT_NODE) return;
  node.textContent = node.textContent.replace(/^\s+/, "");
  if (!node.textContent) node.remove();
}

function migrateLegacyAutomaticMarks() {
  let changed = false;
  editor.querySelectorAll("a.page-mark.page-auto").forEach(mark => {
    const block = findEditableBlock(mark);
    if (!block) return;
    let first = block.firstChild;
    while (first?.nodeType === Node.TEXT_NODE && !first.textContent.trim()) first = first.nextSibling;
    if (first !== mark) return;
    let firstPage = null, firstPos;
    while (first?.nodeType === Node.ELEMENT_NODE && first.matches("a.page-mark.page-auto")) {
      if (firstPage === null) {
        const page = Number(first.dataset.page);
        if (Number.isInteger(page) && page > 0) firstPage = page;
        if (first.dataset.pos !== undefined) firstPos = first.dataset.pos;
      }
      const after = first.nextSibling;
      first.remove();
      trimLeadingWhitespace(after);
      first = block.firstChild;
      while (first?.nodeType === Node.TEXT_NODE && !first.textContent.trim()) first = first.nextSibling;
      changed = true;
    }
    if (block.textContent.trim()) {
      if (firstPage && !block.hasAttribute("data-page")) block.dataset.page = String(firstPage);
      if (firstPos !== undefined && !block.hasAttribute("data-pos")) block.dataset.pos = firstPos;
    } else {
      block.removeAttribute("data-page");
      block.removeAttribute("data-pos");
    }
  });
  return changed;
}

let pageMarginFrame = 0;
function requestPageMarginLayout() {
  if (!pageMargin || pageMarginFrame) return;
  pageMarginFrame = requestAnimationFrame(() => {
    pageMarginFrame = 0;
    const editorRect = editor.getBoundingClientRect();
    let previousPage = null;
    const candidates = [...editor.querySelectorAll("p,li,h2,h3,div")].filter(block =>
      block.tagName !== "DIV" || block.parentElement === editor || block.parentElement?.tagName === "UL" || block.parentElement?.tagName === "OL"
    );
    const buttons = [];
    for (const block of candidates) {
      if (block.classList.contains("canvas-block")) { previousPage = null; continue; }
      const page = Number(block.dataset.page);
      if (!Number.isInteger(page) || page < 1) { previousPage = null; continue; }
      const repeated = page === previousPage;
      const button = document.createElement("button");
      button.type = "button";
      button.className = `page-margin-button${repeated ? " repeat" : ""}`;
      button.dataset.page = String(page);
      button.dataset.label = `p. ${page}`;
      if (Number.isFinite(Number(block.dataset.pos))) button.dataset.pos = block.dataset.pos;
      button.setAttribute("aria-label", `Ir para a página ${page} do PDF`);
      button.title = `Ir para a página ${page} do PDF`;
      if (!repeated) button.textContent = `p. ${page}`;
      button.style.top = `${Math.max(0, block.getBoundingClientRect().top - editorRect.top)}px`;
      buttons.push(button);
      previousPage = page;
    }
    pageMargin.replaceChildren(...buttons);
  });
}

pageMargin?.addEventListener("click", event => {
  const button = event.target.closest(".page-margin-button");
  if (!button) return;
  navigateToPdf(Number(button.dataset.page), Number.isFinite(Number(button.dataset.pos)) ? Number(button.dataset.pos) : undefined);
});
editor.addEventListener("scroll", requestPageMarginLayout, { passive: true });
if (typeof ResizeObserver !== "undefined") new ResizeObserver(requestPageMarginLayout).observe(editor);
window.addEventListener("resize", requestPageMarginLayout, { passive: true });

function captureCurrentPage() {
  if (!notebook || !currentPage) return;
  const clone = editor.cloneNode(true);
  clone.querySelectorAll(".canvas-block").forEach(block => block.remove());
  currentPage.html = DOMPurify.sanitize(clone.innerHTML, {
    ALLOWED_TAGS: allowedTags,
    ALLOWED_ATTR: allowedAttributes
  });
}

function schedule() {
  if (!notebook || !currentPage) return;
  captureCurrentPage();
  clearTimeout(timer);
  statusEl.textContent = "Salvando…";
  statusEl.title = "";
  timer = setTimeout(() => { void save(); }, 800);
}

async function save() {
  if (!notebook || !currentPage) return;
  captureCurrentPage();
  if (saving) {
    savePending = true;
    return;
  }
  saving = true;
  savePending = false;
  try {
    const result = await api("/api/notebooks/" + encodeURIComponent(id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(notebook)
    });
    notebook.versao = result.versao;
    notebook.atualizadoEm = result.atualizadoEm;
    statusEl.textContent = "Salvo";
    statusEl.title = "";
  } catch (error) {
    statusEl.textContent = error.code === "VERSION_CONFLICT" ? "Conflito de edição" : "Erro ao salvar";
    statusEl.title = error.message;
    if (error.code === "VERSION_CONFLICT") {
      if (confirm("Este caderno foi alterado em outro dispositivo. Recarregar e descartar suas alterações locais?")) await load();
    } else {
      timer = setTimeout(() => { void save(); }, 3000);
    }
  } finally {
    saving = false;
    if (savePending) {
      savePending = false;
      clearTimeout(timer);
      timer = setTimeout(() => { void save(); }, 250);
    }
  }
}

function getEditorRange() {
  const selection = window.getSelection();
  if (savedRange && editor.contains(savedRange.commonAncestorContainer)) {
    selection.removeAllRanges();
    selection.addRange(savedRange);
  }
  if (!selection || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (range.collapsed || !editor.contains(range.commonAncestorContainer)) return null;
  return range.cloneRange();
}

function applyColor(property, color) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return;
  let range = getEditorRange();
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    savedRange = range.cloneRange();
  }
  if (property === "background-color") {
    const coloredSpan = [...editor.querySelectorAll("span")].find(span => span.style.color && span.textContent);
    if (coloredSpan) {
      const highlightSpan = document.createElement("span");
      highlightSpan.style.setProperty("background-color", color);
      while (coloredSpan.firstChild) highlightSpan.appendChild(coloredSpan.firstChild);
      coloredSpan.appendChild(highlightSpan);
      const selection = window.getSelection();
      const selected = document.createRange();
      selected.selectNodeContents(highlightSpan);
      selection.removeAllRanges();
      selection.addRange(selected);
      savedRange = selected.cloneRange();
      schedule();
      return;
    }
  }
  const span = document.createElement("span");
  span.style.setProperty(property, color);
  span.appendChild(range.extractContents());
  range.insertNode(span);
  const selection = window.getSelection();
  const selected = document.createRange();
  selected.selectNodeContents(span);
  selection.removeAllRanges();
  selection.addRange(selected);
  savedRange = selected.cloneRange();
  schedule();
}

function addPage() {
  captureCurrentPage();
  currentPage = createPage();
  notebook.paginas.push(currentPage);
  render();
  editor.focus();
  schedule();
}

function removePage(pageId) {
  if (notebook.paginas.length <= 1) return;
  const index = notebook.paginas.findIndex(page => page.id === pageId);
  if (index < 0) return;
  const page = notebook.paginas[index];
  if (!confirm(`Excluir a página "${page.titulo}"? Essa ação não pode ser desfeita.`)) return;
  captureCurrentPage();
  notebook.paginas.splice(index, 1);
  if (currentPage.id === pageId) currentPage = notebook.paginas[Math.min(index, notebook.paginas.length - 1)];
  render();
  schedule();
}

tabs.addEventListener("click", event => {
  const deleteButton = event.target.closest("[data-delete-page]");
  if (deleteButton) {
    removePage(deleteButton.dataset.deletePage);
    return;
  }
  const tab = event.target.closest("[data-page]");
  if (!tab || tab.dataset.page === currentPage.id) return;
  wrapAllInlineChildren();
  captureCurrentPage();
  currentPage = notebook.paginas.find(page => page.id === tab.dataset.page) || currentPage;
  render();
  schedule();
});

tabs.addEventListener("dblclick", event => {
  const tab = event.target.closest("[data-page]");
  if (!tab) return;
  const page = notebook.paginas.find(item => item.id === tab.dataset.page);
  if (!page) return;
  const name = prompt("Nome da página", page.titulo);
  if (name?.trim()) {
    page.titulo = name.trim();
    renderTabs();
    schedule();
  }
});

let formattingCommand = false;
function executeEditorCommand(command, value) {
  const selection = window.getSelection();
  const activeBlock = selection?.rangeCount ? findEditableBlock(selection.anchorNode) : null;
  editor.focus();
  formattingCommand = true;
  document.execCommand(command, false, value || null);
  formattingCommand = false;
  const nextSelection = window.getSelection();
  const nextBlock = nextSelection?.rangeCount ? findEditableBlock(nextSelection.anchorNode) : activeBlock;
  if (command === "formatBlock" && nextBlock && nextBlock !== activeBlock) {
    nextBlock.removeAttribute("data-page");
    nextBlock.removeAttribute("data-pos");
    addAutomaticPageMark();
  }
  schedule();
  requestPageMarginLayout();
}

document.querySelector(".toolbar").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.cmd) {
    executeEditorCommand(button.dataset.cmd, button.dataset.value || null);
  } else if (button.dataset.highlight) {
    applyColor("background-color", button.dataset.highlight);
  }
});

document.getElementById("blockStyle").addEventListener("change", event => {
  executeEditorCommand("formatBlock", event.target.value);
});
document.getElementById("applyTextColor").onclick = () => applyColor("color", document.getElementById("textColor").value);
document.getElementById("applyHighlightColor").onclick = () => applyColor("background-color", document.getElementById("highlightColor").value);
document.getElementById("removeHighlight").onclick = () => {
  editor.focus();
  document.execCommand("removeFormat");
  schedule();
};
document.getElementById("bookmarkPage").onclick = event => {
  currentPage.marcada = !currentPage.marcada;
  renderTabs();
  schedule();
};
autoPageButton?.addEventListener("click", () => {
  if (notebook?.tipo !== "apostila") return;
  autoPageEnabled = !autoPageEnabled;
  localStorage.setItem("notebookAutomaticPage", String(autoPageEnabled));
  autoPageButton.setAttribute("aria-pressed", String(autoPageEnabled));
});
document.getElementById("addPage").onclick = addPage;
document.getElementById("print").onclick = () => print();
document.getElementById("export").onclick = () => {
  location.href = "/api/notebooks/" + encodeURIComponent(id) + "/export";
};
document.getElementById("addCanvas").onclick = () => {
  const quadroId = crypto.randomUUID();
  currentPage.quadros[quadroId] = { altura: 180, tracos: [], ...(notebook?.tipo === "apostila" && currentPdfPage ? { pagina: currentPdfPage.page, ...(Number.isFinite(currentPdfPage.top) ? { pos: currentPdfPage.top } : {}) } : {}) };
  insertCanvas(quadroId, currentPage.quadros[quadroId]);
  schedule();
};

editor.addEventListener("input", () => {
  wrapInlineChildrenAtCaret();
  if (!formattingCommand) addAutomaticPageMark();
  requestPageMarginLayout();
  schedule();
});
editor.addEventListener("paste", () => setTimeout(() => { wrapInlineChildrenAtCaret(); addAutomaticPageMark(); requestPageMarginLayout(); schedule(); }, 0));
editor.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.shiftKey) return;
  const selection = window.getSelection();
  const block = selection?.rangeCount ? findEditableBlock(selection.anchorNode) : null;
  if (!block?.dataset.page) return;
  const page = block.dataset.page, pos = block.dataset.pos;
  block.removeAttribute("data-page");
  block.removeAttribute("data-pos");
  setTimeout(() => {
    const selectionAfterEnter = window.getSelection();
    const newBlock = selectionAfterEnter?.rangeCount ? findEditableBlock(selectionAfterEnter.anchorNode) : null;
    if (newBlock && newBlock !== block) {
      newBlock.removeAttribute("data-page");
      newBlock.removeAttribute("data-pos");
    }
    if (block.isConnected && block.textContent.trim()) {
      block.dataset.page = page;
      if (pos !== undefined) block.dataset.pos = pos;
    }
    requestPageMarginLayout();
    schedule();
  }, 0);
});
editor.addEventListener("click", event => {
  const mark = event.target.closest(".page-mark,.page-reference-button");
  if (mark) {
    event.preventDefault();
    const page = Number(mark.dataset.page), top = Number(mark.dataset.pos);
    navigateToPdf(page, Number.isFinite(top) ? top : undefined);
  }
});
document.getElementById("title").addEventListener("input", event => {
  notebook.titulo = event.target.value;
  schedule();
});
document.addEventListener("selectionchange", () => {
  const selection = window.getSelection();
  if (selection?.rangeCount && editor.contains(selection.anchorNode)) savedRange = selection.getRangeAt(0).cloneRange();
});
window.addEventListener("beforeunload", () => {
  if (timer) {
    clearTimeout(timer);
    void save();
  }
});

function ensureCanvasPageMark(wrapper, quadro) {
  const tools = wrapper.querySelector(".canvas-tools");
  tools.querySelector(".canvas-page-mark")?.remove();
  const page = Number(quadro.pagina);
  if (!Number.isInteger(page) || page < 1) return;
  const badge = document.createElement("button");
  badge.type = "button";
  badge.className = "page-mark page-reference-button canvas-page-mark";
  badge.dataset.page = String(page);
  const pos = quadro.pos ?? quadro.posicao;
  if (Number.isFinite(Number(pos))) badge.dataset.pos = String(pos);
  badge.contentEditable = "false";
  badge.setAttribute("aria-label", `Ir para a página ${page} do PDF`);
  badge.title = `Ir para a página ${page} do PDF`;
  badge.textContent = `p. ${page}`;
  tools.prepend(badge);
}

function insertCanvas(quadroId, quadro) {
  const wrapper = document.createElement("div");
  wrapper.className = "canvas-block";
  wrapper.dataset.quadro = quadroId;
  wrapper.innerHTML = '<div class="canvas-tools"><select class="tool" aria-label="Ferramenta de desenho"><option value="pen">Caneta</option><option value="highlight">Marca-texto livre</option><option value="circle">Círculo</option><option value="arrow">Seta</option><option value="eraser">Apagar último traço</option></select><input class="color" type="color" value="#202020" aria-label="Cor do traço"><button class="undo" type="button">Desfazer traço</button><button class="clear" type="button">Limpar quadro</button></div><canvas aria-label="Área de desenho"></canvas>';
  ensureCanvasPageMark(wrapper, quadro);
  editor.append(wrapper);
  requestPageMarginLayout();
  setupCanvas(wrapper.querySelector("canvas"), quadro, wrapper);
}

function setupCanvas(canvas, quadro, wrapper) {
  const context = canvas.getContext("2d");
  let drawing = false;
  let points = [];
  let tool = "pen";
  let color = "#202020";
  const ratio = () => window.devicePixelRatio || 1;

  function drawTrace(trace) {
    if (!trace.points?.length) return;
    context.beginPath();
    context.strokeStyle = trace.cor || "#202020";
    context.lineWidth = trace.tool === "highlight" ? 12 : trace.largura || 2;
    context.globalAlpha = trace.tool === "highlight" ? 0.35 : 1;
    context.lineCap = "round";
    context.lineJoin = "round";
    const first = trace.points[0];
    const last = trace.points[trace.points.length - 1];
    if (trace.tool === "circle" && trace.points.length > 1) {
      context.ellipse((first.x + last.x) / 2, (first.y + last.y) / 2, Math.abs(last.x - first.x) / 2, Math.abs(last.y - first.y) / 2, 0, 0, Math.PI * 2);
    } else {
      context.moveTo(first.x, first.y);
      trace.points.slice(1).forEach(point => context.lineTo(point.x, point.y));
      if (trace.tool === "arrow" && trace.points.length > 1) {
        const angle = Math.atan2(last.y - first.y, last.x - first.x);
        const head = 10;
        context.moveTo(last.x, last.y);
        context.lineTo(last.x - head * Math.cos(angle - Math.PI / 6), last.y - head * Math.sin(angle - Math.PI / 6));
        context.moveTo(last.x, last.y);
        context.lineTo(last.x - head * Math.cos(angle + Math.PI / 6), last.y - head * Math.sin(angle + Math.PI / 6));
      }
    }
    context.stroke();
    context.globalAlpha = 1;
  }

  function redraw() {
    const width = canvas.clientWidth;
    const scale = ratio();
    if (!width) return;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(quadro.altura * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, quadro.altura);
    quadro.tracos.forEach(drawTrace);
  }

  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    tool = wrapper.querySelector(".tool").value;
    color = wrapper.querySelector(".color").value;
    points = [point(event)];
    drawing = true;
  });
  canvas.addEventListener("pointermove", event => {
    if (!drawing) return;
    points.push(point(event));
    redraw();
    drawTrace({ tool, cor: color, largura: 2, points });
  });
  canvas.addEventListener("pointerup", () => {
    if (!drawing) return;
    drawing = false;
    if (tool === "eraser") quadro.tracos.pop();
    else {
      quadro.tracos.push({ tool, cor: color, largura: 2, points });
      if (!quadro.pagina && notebook?.tipo === "apostila" && currentPdfPage) {
        quadro.pagina = currentPdfPage.page;
        if (Number.isFinite(currentPdfPage.top)) quadro.pos = currentPdfPage.top;
        ensureCanvasPageMark(wrapper, quadro);
      }
    }
    redraw();
    schedule();
  });
  canvas.addEventListener("pointercancel", () => { drawing = false; });
  wrapper.querySelector(".undo").onclick = () => { quadro.tracos.pop(); redraw(); schedule(); };
  wrapper.querySelector(".clear").onclick = () => { quadro.tracos = []; redraw(); schedule(); };
  redraw();
  new ResizeObserver(redraw).observe(canvas);
}

window.addEventListener("message", event => {
  if (event.source !== window.parent || event.origin !== location.origin) return;
  if (event.data?.type === "currentPdfPage") {
    const page = Number(event.data.page), top = Number(event.data.top);
    if (Number.isInteger(page) && page > 0) currentPdfPage = { page, ...(Number.isFinite(top) ? { top } : {}) };
    return;
  }
  if (event.data?.type !== "markPage") return;
  const pageNumber = Number(event.data.page);
  if (!Number.isInteger(pageNumber) || pageNumber < 1) return;
  const link = document.createElement("a");
  link.className = "page-mark";
  link.href = "#";
  link.dataset.page = String(pageNumber);
  link.textContent = `Página ${pageNumber}`;
  link.contentEditable = "false";
  link.title = `Ir para a página ${pageNumber} do PDF`;
  const top = Number(event.data.top);
  if (Number.isFinite(top)) link.dataset.pos = String(top);
  editor.append(link);
  schedule();
});

function navigateToPdf(page, top) {
  if (!Number.isInteger(page) || page < 1) return;
  if (window.parent !== window) window.parent.postMessage({ type: "goToPdfPage", page, ...(Number.isFinite(top) ? { top } : {}) }, location.origin);
  else if (notebook?.tipo === "apostila" && notebook.arquivoId) location.href = `/leitor.html?id=${encodeURIComponent(notebook.arquivoId)}&page=${page}`;
}

function addAutomaticPageMark() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) return;
  const block = findEditableBlock(selection.anchorNode);
  if (!block) return;
  if (!block.textContent.trim()) {
    const wasAutomatic = block.classList.contains("page-auto");
    block.removeAttribute("data-page");
    block.removeAttribute("data-pos");
    if (wasAutomatic) block.classList.remove("page-auto", "page-mark");
    requestPageMarginLayout();
    return;
  }
  if (block.dataset.page || !autoPageEnabled || notebook?.tipo !== "apostila" || !currentPdfPage) return;
  block.dataset.page = String(currentPdfPage.page);
  if (Number.isFinite(currentPdfPage.top)) block.dataset.pos = String(currentPdfPage.top);
  block.classList.add("page-auto", "page-mark");
  requestPageMarginLayout();
}

window.parent?.postMessage({ type: "pageChangedReady" }, location.origin);
void load();
