let notebook, currentPage, timer, saving = false, savePending = false, savedRange = null, currentPdfPage = null, plainPasteRequested = false;
const params = new URLSearchParams(location.search);
const id = params.get("id");
const editor = document.getElementById("editor");
const tabs = document.getElementById("tabs");
const statusEl = document.getElementById("status");
const pageMargin = document.getElementById("pageMargin");
const allowedTags = ["b", "strong", "i", "em", "u", "h1", "h2", "h3", "p", "div", "br", "ul", "ol", "li", "span", "blockquote", "a", "mark", "canvas", "code", "input"];
const allowedAttributes = ["href", "style", "data-page", "data-pos", "class", "title", "data-callout", "data-fold", "data-icon", "data-wikilink", "data-tag", "data-task", "type", "checked"];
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
  const migratedCalloutPages = migrateCalloutPageMetadata();
  editor.querySelectorAll(":scope > blockquote.callout:last-child").forEach(ensureCalloutExitParagraph);
  editor.querySelectorAll(".page-mark").forEach(mark => {
    mark.contentEditable = "false";
    const page = Number(mark.dataset.page);
    if (Number.isInteger(page) && page > 0) mark.title = `Ir para a página ${page} do PDF`;
  });
  Object.entries(currentPage.quadros || {}).forEach(([quadId, quadro]) => insertCanvas(quadId, quadro));
  requestPageMarginLayout();
  if (migrated || mergedBugBlocks || migratedCalloutPages) schedule();
}

function findEditableBlock(node) {
  if (!node || !editor.contains(node)) return null;
  let element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  while (element && element !== editor) {
    if (/^(P|LI|H2|H3)$/.test(element.tagName)) return element;
    if (element.tagName === "BLOCKQUOTE" && !element.classList.contains("callout")) return element;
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
  if (parent !== editor && !(parent.matches?.("blockquote.callout"))) return;
  const startIndex = [...parent.childNodes].indexOf(first);
  const anchorAtParent = selection?.anchorNode === parent;
  const anchorOffset = anchorAtParent ? selection.anchorOffset : -1;
  const includesAnchorBoundary = anchorAtParent && anchorOffset >= startIndex && anchorOffset <= startIndex + nodes.length;
  const paragraph = document.createElement("p");
  parent.insertBefore(paragraph, first);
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
  const callout = selection.anchorNode.closest?.("blockquote.callout") || selection.anchorNode.parentElement?.closest("blockquote.callout");
  if (selection.anchorNode.closest?.(".callout-title") || selection.anchorNode.parentElement?.closest(".callout-title")) return null;
  const parent = callout || editor;
  let top = selection.anchorNode === parent
    ? parent.childNodes[Math.min(selection.anchorOffset, parent.childNodes.length - 1)] || parent.childNodes[parent.childNodes.length - 1]
    : selection.anchorNode;
  while (top?.parentNode !== parent && top?.parentNode) top = top.parentNode;
  if (!top || isEditorBlock(top)) return null;
  const children = [...parent.childNodes], index = children.indexOf(top);
  if (index < 0) return null;
  let start = index, end = index + 1;
  const isBoundary = node => isEditorBlock(node) || node?.classList?.contains("callout-title");
  while (start > 0 && !isBoundary(children[start - 1])) start--;
  while (end < children.length && !isBoundary(children[end])) end++;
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

function isPdfTextLayerHtml(html) {
  return /(?:class|id)\s*=\s*(["'])[^"']*(?:textLayer|markedContent|endOfContent)[^"']*\1/i.test(html || "");
}

function reflowPdfText(text) {
  const paragraphs = [];
  const sourceLines = String(text || "").replace(/\u00ad/g, "").replace(/\r\n?/g, "\n").split("\n").map(line => line.replace(/\u00a0/g, " ").replace(/[\t ]+/g, " ").trim());
  const averageLength = sourceLines.filter(Boolean).reduce((sum, line) => sum + line.length, 0) / Math.max(1, sourceLines.filter(Boolean).length);
  let lines = [];
  const flush = () => {
    const value = lines.join(" ").replace(/[\t ]+/g, " ").trim();
    if (value) paragraphs.push(value);
    lines = [];
  };
  for (const line of sourceLines) {
    if (!line) { flush(); continue; }
    if (!lines.length) { lines.push(line); continue; }
    const previous = lines[lines.length - 1];
    if (/[\p{L}]-$/u.test(previous) && /^\p{Ll}/u.test(line)) lines[lines.length - 1] = previous.slice(0, -1) + line;
    else if (/[.:;?!]$/.test(previous) && /^[\p{Lu}\d]/u.test(line) && previous.length < averageLength * 0.8) { flush(); lines.push(line); }
    else lines[lines.length - 1] = `${previous} ${line}`;
  }
  flush();
  return paragraphs;
}

function insertReflowedPdfText(text) {
  const paragraphs = reflowPdfText(text).map(text => ({ text }));
  return insertPdfParagraphs(paragraphs);
}

function insertPdfParagraphs(paragraphs) {
  if (!paragraphs.length) return false;
  wrapInlineChildrenAtCaret();
  const selection = window.getSelection();
  const range = selection?.rangeCount && editor.contains(selection.anchorNode) ? selection.getRangeAt(0) : null;
  if (!range) return false;
  range.deleteContents();
  const block = findEditableBlock(range.startContainer);
  const parent = block?.parentNode || editor;
  const trailing = document.createDocumentFragment();
  let reference = block?.nextSibling || null;
  let keepPrefix = false;
  if (block && parent.contains(range.startContainer)) {
    const tail = document.createRange();
    tail.setStart(range.startContainer, range.startOffset);
    tail.setEnd(block, block.childNodes.length);
    trailing.append(tail.extractContents());
    keepPrefix = !!block.textContent.trim();
    reference = keepPrefix ? block.nextSibling : block;
  } else if (!block && range.startContainer === editor) {
    reference = editor.childNodes[range.startOffset] || null;
  }

  const fragment = document.createDocumentFragment();
  const pageReference = autoPageEnabled && notebook?.tipo === "apostila" ? currentPdfPage : null;
  const inserted = paragraphs.map(item => {
    const paragraph = document.createElement("p");
    if (item.html !== undefined) paragraph.innerHTML = item.html;
    else paragraph.textContent = item.text;
    const page = item.page || pageReference?.page;
    if (page) {
      paragraph.dataset.page = String(page);
      if (item.pos !== undefined) paragraph.dataset.pos = String(item.pos);
      else if (item.page === undefined && Number.isFinite(pageReference?.top)) paragraph.dataset.pos = String(pageReference.top);
      if (item.page === undefined && pageReference) paragraph.classList.add("page-auto", "page-mark");
    }
    fragment.append(paragraph);
    return paragraph;
  });
  parent.insertBefore(fragment, reference);
  if (block) {
    if (!keepPrefix) block.remove();
    if (trailing.textContent.trim()) {
      const suffix = document.createElement(block.tagName.toLowerCase());
      for (const attribute of [...block.attributes]) suffix.setAttribute(attribute.name, attribute.value);
      suffix.append(trailing);
      parent.insertBefore(suffix, reference);
    }
  }
  const last = inserted[inserted.length - 1];
  const caret = document.createRange();
  caret.selectNodeContents(last);
  caret.collapse(false);
  selection.removeAllRanges();
  selection.addRange(caret);
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
  return true;
}

function richPdfParagraphs(html) {
  const safe = DOMPurify.sanitize(html, { ALLOWED_TAGS: ["p", "strong", "em", "br"], ALLOWED_ATTR: ["data-leitor-pdf", "data-page"] });
  const template = document.createElement("template");
  template.innerHTML = safe;
  const paragraphs = [...template.content.querySelectorAll("p")].map(p => {
    p.querySelectorAll("br").forEach(br => {
      let previous = br.previousSibling, next = br.nextSibling;
      while (previous && previous.nodeType !== Node.TEXT_NODE) previous = previous.lastChild || previous.previousSibling;
      while (next && next.nodeType !== Node.TEXT_NODE) next = next.firstChild || next.nextSibling;
      if (previous?.textContent && /[\p{L}]-$/u.test(previous.textContent) && /^\p{Ll}/u.test(next?.textContent || "")) previous.textContent = previous.textContent.replace(/-$/, "");
      else br.before(document.createTextNode(" "));
      br.remove();
    });
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(node => { node.textContent = node.textContent.replace(/[\t\r\n ]+/g, " "); });
    const first = nodes.find(node => node.textContent.trim()), last = [...nodes].reverse().find(node => node.textContent.trim());
    if (first) first.textContent = first.textContent.replace(/^\s+/, "");
    if (last) last.textContent = last.textContent.replace(/\s+$/, "");
    return { html: p.innerHTML, page: p.dataset.page ? Number(p.dataset.page) : null };
  }).filter(item => item.html.replace(/<[^>]*>/g, "").trim());
  return paragraphs;
}

function insertPlainTextAtSelection(text) {
  editor.focus();
  const selection = window.getSelection();
  let range = selection?.rangeCount && editor.contains(selection.anchorNode) ? selection.getRangeAt(0) : null;
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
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

function migrateCalloutPageMetadata() {
  let changed = false;
  editor.querySelectorAll("blockquote.callout[data-page]").forEach(callout => {
    const firstBlock = callout.querySelector("p,li,h2,h3");
    if (firstBlock && !firstBlock.hasAttribute("data-page")) {
      firstBlock.dataset.page = callout.dataset.page;
      if (callout.dataset.pos !== undefined) firstBlock.dataset.pos = callout.dataset.pos;
    }
    callout.removeAttribute("data-page");
    callout.removeAttribute("data-pos");
    callout.classList.remove("page-auto", "page-mark");
    changed = true;
  });
  return changed;
}

function ensureCalloutExitParagraph(callout) {
  if (!callout?.isConnected || callout.parentElement !== editor || callout.nextElementSibling) return callout?.nextElementSibling || null;
  const paragraph = document.createElement("p");
  paragraph.append(document.createElement("br"));
  editor.insertBefore(paragraph, callout.nextSibling);
  return paragraph;
}

function placeCaretAtStart(node) {
  const range = document.createRange(), selection = window.getSelection();
  range.selectNodeContents(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  editor.focus();
}

function exitCallout(callout, before = false) {
  if (!callout?.isConnected) return;
  let paragraph = before ? callout.previousElementSibling : callout.nextElementSibling;
  if (!paragraph || paragraph.tagName !== "P") {
    paragraph = document.createElement("p");
    paragraph.append(document.createElement("br"));
    editor.insertBefore(paragraph, before ? callout : callout.nextSibling);
  }
  before ? placeCaretAtStart(paragraph) : setCaretAtEnd(paragraph);
  requestPageMarginLayout();
  schedule();
}

function moveCaretOutOfCallout(event) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) return false;
  const callout = selection.anchorNode.parentElement?.closest("blockquote.callout") || selection.anchorNode.closest?.("blockquote.callout");
  if (!callout) return false;
  const block = findEditableBlock(selection.anchorNode);
  if (event.key === "Escape") { event.preventDefault(); exitCallout(callout); return true; }
  const range = selection.getRangeAt(0);
  if ((event.key === "ArrowDown" || event.key === "ArrowRight") && block && !block.nextElementSibling) {
    const end = range.cloneRange(); end.selectNodeContents(block); end.collapse(false);
    if (range.compareBoundaryPoints(Range.END_TO_END, end) === 0) { event.preventDefault(); exitCallout(callout); return true; }
  }
  if (event.key === "ArrowUp" && callout.previousElementSibling === null && block === callout.firstElementChild?.nextElementSibling) {
    const start = range.cloneRange(); start.selectNodeContents(block); start.collapse(true);
    if (range.compareBoundaryPoints(Range.START_TO_START, start) === 0) { event.preventDefault(); exitCallout(callout, true); return true; }
  }
  return false;
}

let pageMarginFrame = 0;
function requestPageMarginLayout() {
  if (!pageMargin || pageMarginFrame) return;
  pageMarginFrame = requestAnimationFrame(() => {
    pageMarginFrame = 0;
    const editorRect = editor.getBoundingClientRect();
    let previousPage = null;
    const candidates = [...editor.querySelectorAll("p,li,h2,h3,div,blockquote")].filter(block =>
      !block.matches("blockquote.callout") && (block.tagName !== "DIV" || block.parentElement === editor || block.parentElement?.tagName === "UL" || block.parentElement?.tagName === "OL")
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
  clone.querySelectorAll('input[type="checkbox"]').forEach(input => {
    if (input.checked) input.setAttribute("checked", "");
    else input.removeAttribute("checked");
  });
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

const calloutTypes = ["note", "abstract", "info", "todo", "tip", "success", "question", "warning", "failure", "danger", "bug", "example", "quote"];
const calloutAliases = { summary: "abstract", tldr: "abstract", hint: "tip", important: "tip", check: "success", done: "success", help: "question", faq: "question", caution: "warning", attention: "warning", fail: "failure", missing: "failure", error: "danger", cite: "quote" };
const calloutChoices = [...calloutTypes, ...Object.keys(calloutAliases)];
const calloutIcons = { note: "ℹ", abstract: "≡", info: "ℹ", todo: "☐", tip: "✦", success: "✓", question: "?", warning: "⚠", failure: "×", danger: "!", bug: "⚙", example: "◇", quote: "❞" };
const calloutAutocomplete = document.getElementById("obsidianAutocomplete");
let calloutSuggestionIndex = 0, calloutSuggestionBlock = null, calloutFold = "+";

function canonicalCalloutType(type) {
  const value = String(type || "note").toLowerCase();
  return calloutAliases[value] || (calloutTypes.includes(value) ? value : "note");
}

function editorSelectionRange() {
  const selection = window.getSelection();
  if (savedRange && editor.contains(savedRange.commonAncestorContainer)) {
    selection.removeAllRanges();
    selection.addRange(savedRange);
  }
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  return editor.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
}

function setCaretAtEnd(node) {
  const selection = window.getSelection(), range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  node.focus?.();
}

function createCalloutElement(type, fold = calloutFold, title = "") {
  const originalType = String(type || "note").toLowerCase();
  const canonical = canonicalCalloutType(type);
  const quote = document.createElement("blockquote");
  quote.className = "callout";
  quote.dataset.callout = calloutChoices.includes(originalType) ? originalType : canonical;
  quote.dataset.fold = fold || "";
  const titleNode = document.createElement("div");
  titleNode.className = "callout-title";
  titleNode.dataset.icon = calloutIcons[canonical] || "ℹ";
  titleNode.textContent = title;
  quote.append(titleNode);
  return quote;
}

function placeCalloutAtCaret(quote, range) {
  const block = findEditableBlock(range.startContainer);
  const parent = block?.parentNode || editor;
  if (block && parent.contains(range.startContainer)) {
    range.deleteContents();
    const tail = document.createRange();
    tail.setStart(range.startContainer, range.startOffset);
    tail.setEnd(block, block.childNodes.length);
    const trailing = tail.extractContents();
    const keepPrefix = !!block.textContent.trim();
    const reference = keepPrefix ? block.nextSibling : block;
    if (!keepPrefix) block.remove();
    parent.insertBefore(quote, reference);
    if (trailing.textContent.trim()) {
      const suffix = document.createElement(block.tagName.toLowerCase());
      for (const attribute of [...block.attributes]) suffix.setAttribute(attribute.name, attribute.value);
      suffix.append(trailing);
      parent.insertBefore(suffix, reference);
    }
  } else {
    range.insertNode(quote);
  }
  const body = document.createElement("p");
  body.append(document.createElement("br"));
  quote.append(body);
  ensureCalloutExitParagraph(quote);
  setCaretAtEnd(body);
}

function applyCallout(type, selectedBlocks = null, title = document.getElementById("obsidianCalloutTitle").value) {
  const range = editorSelectionRange();
  if (!range) return null;
  const quote = createCalloutElement(type, calloutFold, title.trim());
  if (range.collapsed) {
    placeCalloutAtCaret(quote, range);
  } else {
    const blocks = selectedBlocks || [...editor.children].filter(block => !block.classList.contains("canvas-block") && range.intersectsNode(block));
    if (!blocks.length) {
      range.insertNode(quote);
      const body = document.createElement("p"); body.append(document.createElement("br")); quote.append(body); setCaretAtEnd(body);
    } else {
      editor.insertBefore(quote, blocks[0]);
      blocks.forEach(block => quote.append(block));
    }
  }
  ensureCalloutExitParagraph(quote);
  calloutAutocomplete?.setAttribute("aria-hidden", "true");
  schedule();
  requestPageMarginLayout();
  return quote;
}

function createCalloutFromLiteral(block, type, title = "") {
  const quote = createCalloutElement(type, calloutFold, title);
  const body = document.createElement("p");
  if (block.dataset.page) body.dataset.page = block.dataset.page;
  if (block.dataset.pos !== undefined) body.dataset.pos = block.dataset.pos;
  if (block.classList.contains("page-auto")) body.classList.add("page-auto", "page-mark");
  body.append(document.createElement("br"));
  quote.append(body);
  block.replaceWith(quote);
  ensureCalloutExitParagraph(quote);
  setCaretAtEnd(body);
  calloutAutocomplete?.setAttribute("aria-hidden", "true");
  requestPageMarginLayout();
  return quote;
}

function convertTypedCallout() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) return false;
  const block = findEditableBlock(selection.anchorNode);
  const match = block?.textContent.match(/^>\s?\[!([a-z-]+)\](?:\s+(.*))?$/i);
  if (!match) return false;
  createCalloutFromLiteral(block, match[1], match[2] || "");
  return true;
}

function convertObsidianSyntaxBlocks() {
  let converted = 0;
  [...editor.children].forEach(block => {
    if (!isEditorBlock(block)) return;
    const match = block.textContent.match(/^>\s?\[!([a-z-]+)\](?:\s+(.*))?$/i);
    if (!match) return;
    createCalloutFromLiteral(block, match[1], match[2] || "");
    converted++;
  });
  if (converted) schedule();
  return converted;
}

function calloutSuggestionsOpen() {
  return calloutAutocomplete?.getAttribute("aria-hidden") === "false";
}

function hideCalloutAutocomplete() {
  calloutAutocomplete?.setAttribute("aria-hidden", "true");
  calloutSuggestionBlock = null;
}

function updateCalloutAutocomplete() {
  const selection = window.getSelection();
  const block = selection?.rangeCount ? findEditableBlock(selection.anchorNode) : null;
  const match = (block?.textContent || "").match(/^>\s?\[!([a-z-]*)$/i);
  if (!match || !calloutAutocomplete) { hideCalloutAutocomplete(); return; }
  const query = match[1].toLowerCase();
  const suggestions = calloutChoices.filter(type => type.startsWith(query));
  if (!suggestions.length) { hideCalloutAutocomplete(); return; }
  calloutSuggestionBlock = block;
  calloutSuggestionIndex = 0;
  calloutAutocomplete.replaceChildren(...suggestions.map((type, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "option");
    button.dataset.type = type;
    button.setAttribute("aria-selected", String(index === 0));
    button.textContent = "[!" + type + "]";
    return button;
  }));
  calloutAutocomplete.setAttribute("aria-hidden", "false");
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  calloutAutocomplete.style.left = Math.max(8, rect.left) + "px";
  calloutAutocomplete.style.top = Math.max(8, rect.bottom + 4) + "px";
}

function handleCalloutSuggestionKey(event) {
  const options = [...calloutAutocomplete.querySelectorAll('[role="option"]')];
  if (event.key === "Escape") { event.preventDefault(); hideCalloutAutocomplete(); return true; }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    calloutSuggestionIndex = (calloutSuggestionIndex + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
    options.forEach((option, index) => option.setAttribute("aria-selected", String(index === calloutSuggestionIndex)));
    return true;
  }
  if (event.key === "Enter" && options.length) {
    event.preventDefault();
    if (calloutSuggestionBlock?.isConnected) createCalloutFromLiteral(calloutSuggestionBlock, options[calloutSuggestionIndex].dataset.type);
    schedule();
    return true;
  }
  return false;
}

calloutAutocomplete?.addEventListener("mousedown", event => event.preventDefault());
calloutAutocomplete?.addEventListener("click", event => {
  const option = event.target.closest('[role="option"]');
  if (!option || !calloutSuggestionBlock?.isConnected) return;
  createCalloutFromLiteral(calloutSuggestionBlock, option.dataset.type);
  schedule();
});

function applyObsidianInline(kind) {
  const range = editorSelectionRange();
  if (!range) return;
  const selected = !range.collapsed ? range.extractContents() : null;
  const selectedText = selected?.textContent.trim() || "";
  if (kind === "task") {
    const task = document.createElement("p");
    task.className = "obsidian-task";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.task = "true";
    checkbox.setAttribute("contenteditable", "false");
    const label = document.createElement("span");
    if (selected) label.append(selected); else label.textContent = "Tarefa";
    task.append(checkbox, label);
    const block = findEditableBlock(range.startContainer);
    if (block?.parentNode) block.parentNode.insertBefore(task, block.nextSibling);
    else range.insertNode(task);
    setCaretAtEnd(label);
    schedule();
    return;
  }
  const element = kind === "mark" ? document.createElement("mark")
    : kind === "code" ? document.createElement("code")
      : kind === "wikilink" ? document.createElement("a") : document.createElement("span");
  if (kind === "wikilink") {
    const target = selectedText || "link";
    element.className = "obsidian-wikilink";
    element.dataset.wikilink = target;
    element.href = "#" + encodeURIComponent(target);
    if (selected) element.append(selected); else element.textContent = target;
  } else if (kind === "tag") {
    const tag = selectedText.replace(/^#/, "") || "tag";
    element.className = "obsidian-tag";
    element.dataset.tag = "#" + tag;
    element.textContent = "#" + tag;
  } else if (selected) element.append(selected);
  else element.textContent = kind === "mark" ? "realce" : "código";
  range.insertNode(element);
  setCaretAtEnd(element);
  schedule();
}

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
  if (button.id === "exitCallout") {
    const range = editorSelectionRange();
    const callout = range?.startContainer.parentElement?.closest("blockquote.callout") || range?.startContainer.closest?.("blockquote.callout");
    if (callout) exitCallout(callout);
  } else if (button.dataset.obsidianCallout) {
    applyCallout(button.dataset.obsidianCallout);
  } else if (button.dataset.obsidianInline) {
    applyObsidianInline(button.dataset.obsidianInline);
  } else if (button.id === "convertObsidianSyntax") {
    convertObsidianSyntaxBlocks();
  } else if (button.dataset.cmd) {
    executeEditorCommand(button.dataset.cmd, button.dataset.value || null);
  } else if (button.dataset.highlight) {
    applyColor("background-color", button.dataset.highlight);
  }
});

document.getElementById("blockStyle").addEventListener("change", event => {
  executeEditorCommand("formatBlock", event.target.value);
});
document.getElementById("obsidianCalloutType").addEventListener("change", event => applyCallout(event.target.value));
document.getElementById("obsidianCalloutFold").addEventListener("click", event => {
  calloutFold = calloutFold === "+" ? "-" : "+";
  event.currentTarget.textContent = calloutFold;
  event.currentTarget.setAttribute("aria-pressed", String(calloutFold === "-"));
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
document.getElementById("exportObsidian").onclick = () => {
  const references = document.getElementById("obsidianExportReferences").checked ? "1" : "0";
  location.href = "/api/notebooks/" + encodeURIComponent(id) + "/export/obsidian?references=" + references;
};
document.getElementById("addCanvas").onclick = () => {
  const quadroId = crypto.randomUUID();
  currentPage.quadros[quadroId] = { altura: 180, tracos: [], ...(notebook?.tipo === "apostila" && currentPdfPage ? { pagina: currentPdfPage.page, ...(Number.isFinite(currentPdfPage.top) ? { pos: currentPdfPage.top } : {}) } : {}) };
  insertCanvas(quadroId, currentPage.quadros[quadroId]);
  schedule();
};

editor.addEventListener("input", () => {
  wrapInlineChildrenAtCaret();
  migrateCalloutPageMetadata();
  if (!formattingCommand) addAutomaticPageMark();
  if (!convertTypedCallout()) updateCalloutAutocomplete();
  requestPageMarginLayout();
  schedule();
});
editor.addEventListener("paste", event => {
  const plainText = event.clipboardData?.getData("text/plain") || "";
  if (plainPasteRequested) {
    plainPasteRequested = false;
    event.preventDefault();
    insertPlainTextAtSelection(plainText);
    return;
  }
  const html = event.clipboardData?.getData("text/html") || "";
  if (/data-leitor-pdf\s*=\s*["']1["']/i.test(html)) {
    const paragraphs = richPdfParagraphs(html);
    if (paragraphs.length && insertPdfParagraphs(paragraphs)) event.preventDefault();
    return;
  }
  if (isPdfTextLayerHtml(html)) {
    if (insertReflowedPdfText(plainText)) event.preventDefault();
    return;
  }
  setTimeout(() => { wrapInlineChildrenAtCaret(); addAutomaticPageMark(); requestPageMarginLayout(); schedule(); }, 0);
});
editor.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v") plainPasteRequested = true;
  if (calloutSuggestionsOpen() && ["ArrowDown", "ArrowUp", "Escape", "Enter"].includes(event.key)) {
    if (handleCalloutSuggestionKey(event)) return;
  }
  if (event.key === "Enter" && convertTypedCallout()) {
    event.preventDefault();
    updateCalloutAutocomplete();
    schedule();
    return;
  }
  if (moveCaretOutOfCallout(event)) return;
  if (event.key === "Enter" && !event.shiftKey) {
    const selection = window.getSelection();
    const block = selection?.rangeCount ? findEditableBlock(selection.anchorNode) : null;
    const callout = block?.closest("blockquote.callout");
    if (callout && block.tagName === "P" && !block.textContent.trim() && block.nextElementSibling === null) {
      event.preventDefault();
      block.remove();
      exitCallout(callout);
      return;
    }
  }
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
editor.addEventListener("keyup", event => {
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v") plainPasteRequested = false;
});
editor.addEventListener("click", event => {
  const mark = event.target.closest(".page-mark,.page-reference-button");
  if (mark) {
    event.preventDefault();
    const page = Number(mark.dataset.page), top = Number(mark.dataset.pos);
    navigateToPdf(page, Number.isFinite(top) ? top : undefined);
  }
});
editor.addEventListener("change", event => {
  if (event.target.matches('.obsidian-task input[type="checkbox"]')) schedule();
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
