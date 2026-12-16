async function api(path, options={}) {
  const response=await fetch(path,options);
  if(!response.ok) throw new Error((await response.json().catch(()=>({message:"Erro"}))).message);
  return response.status===204?null:response.json();
}
function escapeHtml(s){const e=document.createElement("span");e.textContent=s||"";return e.innerHTML}
function formatSize(bytes){if(bytes<1024)return bytes+" B";if(bytes<1024*1024)return (bytes/1024).toFixed(1)+" KB";return (bytes/1024/1024).toFixed(1)+" MB"}

let files=[], notebooks=[], disciplines=[], manualFolders=[], active={kind:"all",value:"",name:"Todas as apostilas"}, selected=new Set(), lastIndex=-1, previewItems=[];
const queue=[];
let running=0;
let maxConcurrency=2;
let maxPdfSizeMb=200;

async function loadData(){
  document.getElementById("libraryItems").setAttribute("aria-busy","true");
  try{
    [files,notebooks,disciplines,manualFolders]=await Promise.all([api("/api/files"),api("/api/notebooks"),api("/api/disciplines"),api("/api/folders")]);
    renderFolders();renderItems();
  }catch(error){
    document.getElementById("libraryItems").innerHTML=`<div role="alert">Não foi possível carregar a biblioteca: ${escapeHtml(error.message)}</div>`;
  }finally{document.getElementById("libraryItems").removeAttribute("aria-busy")}
}

function folderCount(folder){
  if(folder.kind==="all")return files.length;
  if(folder.kind==="none")return files.filter(f=>!f.folder).length+notebooks.filter(n=>n.tipo==="livre"&&!n.pasta).length;
  if(folder.kind==="discipline")return files.filter(f=>f.folder===folder.value).length+notebooks.filter(n=>n.tipo==="livre"&&n.pasta===folder.value).length;
  return files.filter(f=>f.folder===folder.value).length+notebooks.filter(n=>n.tipo==="livre"&&n.pasta===folder.value).length;
}
function allFolderDefinitions(){
  const list=[{kind:"all",value:"",name:"Todas as apostilas"}, {kind:"none",value:"",name:"Sem disciplina"}];
  for(const d of disciplines.slice().sort((a,b)=>a.ordem-b.ordem))list.push({kind:"discipline",value:d.pasta,name:d.nome,color:d.cor});
  for(const name of manualFolders)if(!list.some(f=>f.value===name))list.push({kind:"manual",value:name,name});
  return list;
}
function renderFolders(){
  const nav=document.getElementById("folders");
  nav.innerHTML=allFolderDefinitions().map((folder,index)=>{
    const activeClass=folder.kind===active.kind&&folder.value===active.value?"active":"";
    const menu=folder.kind==="discipline"||folder.kind==="manual"?'<button class="folder-menu" type="button" aria-label="Menu da pasta">⋯</button>':"";
    return `<div class="folder-row">${menu?`<div class="folder-row-main"><button class="folder-button ${activeClass}" data-folder="${escapeHtml(folder.value)}" data-kind="${folder.kind}" data-index="${index}" data-testid="pasta-${escapeHtml(folder.name)}" role="treeitem" aria-selected="${activeClass?"true":"false"}">
      ${folder.color?`<span class="folder-color" style="background:${escapeHtml(folder.color)}"></span>`:"<span class=\"folder-color\" style=\"background:#94a3b8\"></span>"}
      <span class="folder-name">${escapeHtml(folder.name)}</span><span class="folder-count">${folderCount(folder)}</span>
    </button>${menu}</div>`:`<button class="folder-button ${activeClass}" data-folder="${escapeHtml(folder.value)}" data-kind="${folder.kind}" data-index="${index}" data-testid="pasta-${escapeHtml(folder.name)}" role="treeitem" aria-selected="${activeClass?"true":"false"}">
      ${folder.color?`<span class="folder-color" style="background:${escapeHtml(folder.color)}"></span>`:"<span class=\"folder-color\" style=\"background:#94a3b8\"></span>"}
      <span class="folder-name">${escapeHtml(folder.name)}</span><span class="folder-count">${folderCount(folder)}</span>
    </button></div>`}`;
  }).join("");
  nav.querySelectorAll(".folder-button").forEach(button=>{
    button.onclick=()=>activateFolder(button.dataset.kind,button.dataset.folder);
    button.onkeydown=e=>folderKey(e);
    button.ondragover=e=>{e.preventDefault();button.classList.add("active")};
    button.ondragleave=()=>button.classList.remove("active");
    button.ondrop=e=>{
      e.preventDefault();button.classList.remove("active");
      if(e.dataTransfer.files?.length){uploadFiles(e.dataTransfer.files,folderDestination(button));return}
      const ids=JSON.parse(e.dataTransfer.getData("text/plain")||"[]");
      if(ids.length)movePdfIds(ids,folderDestination(button));
    };
  });
  nav.querySelectorAll(".folder-menu").forEach(menu=>{
    menu.onclick=()=>{
      const row=menu.closest(".folder-row");const button=row.querySelector(".folder-button");const action=prompt("Digite RENOMEAR ou EXCLUIR");
      if(action==="RENOMEAR"){const nome=prompt("Novo nome",button.querySelector(".folder-name").textContent);if(!nome)return;api("/api/folders/"+encodeURIComponent(button.dataset.folder),{method:"PATCH",headers:{"Content-Type":"application/json","X-Requested-With":"XMLHttpRequest"},body:JSON.stringify({nome})}).then(loadData).catch(error=>showToast(error.message))}
      if(action==="EXCLUIR"&&confirm("Excluir esta pasta se estiver vazia?"))api("/api/folders/"+encodeURIComponent(button.dataset.folder),{method:"DELETE",headers:{"X-Requested-With":"XMLHttpRequest"}}).then(loadData).catch(error=>showToast(error.message));
    };
  });
}
function folderDestination(button){
  if(button.dataset.kind==="all")return "";
  if(button.dataset.kind==="none")return "";
  return button.dataset.folder;
}
function activateFolder(kind,value){
  const def=allFolderDefinitions().find(f=>f.kind===kind&&f.value===value)||allFolderDefinitions()[0];
  active=def;selected.clear();lastIndex=-1;renderFolders();renderItems();
  if(innerWidth<=800)document.getElementById("folderColumn").classList.remove("open");
}
function folderKey(e){
  const buttons=[...document.querySelectorAll(".folder-button")],idx=buttons.indexOf(e.currentTarget);
  if(["ArrowDown","ArrowUp","Enter"].includes(e.key)){
    e.prevent; if(e.key==="Enter"){e.currentTarget.click();return}
    const next=Math.max(0,Math.min(buttons.length-1,idx+(e.key==="ArrowDown"?1:-1)));buttons[next].focus();
  }
}

function itemsForFolder(){
  let pdfItems=[];
  if(active.kind==="all")pdfItems=files;
  else if(active.kind==="none")pdfItems=files.filter(f=>!f.folder);
  else pdfItems=files.filter(f=>f.folder===active.value);
  const itemArray=pdfItems.map(f=>({kind:"pdf",id:f.id,name:f.name,size:f.size,mtime:f.mtime,folder:f.folder,annotated:f.annotated,hasNotebook:f.hasNotebook}));
  let notebookItems=[];
  if(active.kind==="all")notebookItems=notebooks.filter(n=>n.tipo==="livre");
  else if(active.kind==="none")notebookItems=notebooks.filter(n=>n.tipo==="livre"&&!n.pasta);
  else notebookItems=notebooks.filter(n=>n.tipo==="livre"&&n.pasta===active.value);
  itemArray.push(...notebookItems.map(n=>({kind:"notebook",id:n.id,name:n.titulo,size:0,mtime:n.atualizadoEm,folder:n.pasta||""})));
  return itemArray;
}
function renderItems(){
  const query=document.getElementById("localFilter").value.trim().toLocaleLowerCase("pt-BR");
  const sort=document.getElementById("sortFiles").value;
  let items=itemsForFolder().filter(item=>item.name.toLocaleLowerCase("pt-BR").includes(query));
  items.sort((a,b)=>sort==="size"?b.size-a.size:sort==="mtime"?String(b.mtime||"").localeCompare(String(a.mtime||"")):a.name.localeCompare(b.name,"pt-BR"));
  document.getElementById("activeFolderTitle").textContent=active.name;
  document.getElementById("activeFolderCounts").textContent=`${items.length} itens`;
  document.getElementById("libraryItems").innerHTML=items.length?items.map((item,index)=>`
    <div class="library-item ${selected.has(item.kind+":"+item.id)?"selected":""}" data-kind="${item.kind}" data-id="${item.id}" data-index="${index}" data-testid="item-${escapeHtml(item.name)}" draggable="${item.kind==="pdf"}">
      ${item.kind==="pdf"?`<input type="checkbox" aria-label="Selecionar ${escapeHtml(item.name)}" ${selected.has("pdf:"+item.id)?"checked":""}>`:"<span class=\"item-kind\">C</span>"}
      <span class="item-kind">${item.kind==="pdf"?"PDF":"C"}</span>
      <div class="library-item-main"><strong>${escapeHtml(item.name)}</strong><small>${item.kind==="pdf"?formatSize(item.size)+" · "+(item.mtime?new Date(item.mtime).toLocaleDateString("pt-BR"):"")+" · "+(item.annotated?"Anotada":"")+(item.hasNotebook?" · Tem caderno":""): "Caderno livre"}</small></div>
      <a href="${item.kind==="pdf"?"/leitor.html?id="+encodeURIComponent(item.id):"/caderno.html?id="+encodeURIComponent(item.id)}" data-testid="abrir-${escapeHtml(item.name)}">Abrir</a>
    </div>`).join(""):`<div role="status" data-testid="biblioteca-vazia">Nenhum item nesta pasta.</div>`;
  bindItems();
  renderSelectionBar();
}
function bindItems(){
  document.querySelectorAll(".library-item").forEach(row=>{
    const checkbox=row.querySelector('input[type="checkbox"]');
    if(checkbox)checkbox.onchange=e=>{
      const key="pdf:"+row.dataset.id;const index=Number(row.dataset.index);
      if(e.shiftKey&&lastIndex>=0){const rows=[...document.querySelectorAll(".library-item")];for(let i=Math.min(lastIndex,index);i<=Math.max(lastIndex,index);i++)selected.add("pdf:"+rows[i].dataset.id)}else if(e.ctrlKey||e.metaKey){selected.has(key)?selected.delete(key):selected.add(key)}else{selected.has(key)?selected.delete(key):selected.add(key)}
      lastIndex=index;renderItems();
    };
    row.onclick=e=>{
      if(e.target.tagName==="A"||e.target.tagName==="INPUT")return;
      if(e.ctrlKey||e.metaKey||e.shiftKey){
        const key=row.dataset.kind+":"+row.dataset.id,index=Number(row.dataset.index);
        if(e.shiftKey&&lastIndex>=0){const rows=[...document.querySelectorAll(".library-item")];for(let i=Math.min(lastIndex,index);i<=Math.max(lastIndex,index);i++){const r=rows[i];if(r.dataset.kind==="pdf")selected.add("pdf:"+r.dataset.id)}}else selected.has(key)?selected.delete(key):selected.add(key);
        lastIndex=index;renderItems();
      }
    };
    row.ondragstart=e=>{
      const ids=[...selected].filter(k=>k.startsWith("pdf:")).map(k=>k.slice(4));
      const dragIds=ids.includes(row.dataset.id)?ids:row.dataset.kind==="pdf"?[row.dataset.id]:[];
      e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",JSON.stringify(dragIds));
      const ghost=document.createElement("div");ghost.textContent=dragIds.length>1?`${dragIds.length} arquivos`:"Mover arquivo";document.body.append(ghost);ghost.style.cssText="position:fixed;top:-100px";e.dataTransfer.setDragImage(ghost,10,10);setTimeout(()=>ghost.remove(),0);
    };
  });
}
function renderSelectionBar(){
  let bar=document.getElementById("selectionBar");
  if(!bar){bar=document.createElement("div");bar.id="selectionBar";bar.className="selection-bar";bar.dataset.testid="barra-selecao";document.getElementById("libraryDetail").append(bar)}
  if(!selected.size){bar.hidden=true;return}
  bar.hidden=false;bar.innerHTML=`<strong>${selected.size} selecionado(s)</strong><span><button id="moveSelected" type="button">Mover para…</button><button id="clearSelection" type="button">Cancelar</button></span>`;
  document.getElementById("moveSelected").onclick=openMoveDialog;
  document.getElementById("clearSelection").onclick=()=>{selected.clear();renderItems()};
}

function openMoveDialog(){
  const dialog=document.getElementById("moveDialog"),select=document.getElementById("moveDestination");
  const defs=allFolderDefinitions().filter(f=>f.kind!=="all");
  select.innerHTML=defs.map(f=>`<option value="${escapeHtml(f.value)}">${escapeHtml(f.name)}</option>`).join("");
  dialog.showModal();
  document.getElementById("moveFolderFilter").oninput=e=>{const q=e.target.value.toLocaleLowerCase("pt-BR");[...select.options].forEach(o=>o.hidden=!o.text.toLocaleLowerCase("pt-BR").includes(q))};
  document.getElementById("moveConfirm").onclick=()=>movePdfIds([...selected].filter(k=>k.startsWith("pdf:")).map(k=>k.slice(4)),select.value,document.getElementById("movePolicy").value);
  document.getElementById("moveCancel").onclick=()=>dialog.close();
}
async function movePdfIds(ids,destination,policy="manter ambos"){
  if(!ids.length)return;
  try{
    const result=await api("/api/files/move",{method:"POST",headers:{"Content-Type":"application/json","X-Requested-With":"XMLHttpRequest"},body:JSON.stringify({ids,destino:destination,conflito:policy})});
    selected.clear();await loadData();showToast(`${result.movidos} arquivos movidos`,result.undoToken);
  }catch(error){showToast("Erro ao mover: "+error.message)}
  document.getElementById("moveDialog").close();
}
function showToast(message,undoToken){
  let toast=document.querySelector(".toast");if(!toast){toast=document.createElement("div");toast.className="toast";toast.setAttribute("aria-live","polite");document.body.append(toast)}
  toast.innerHTML=`${escapeHtml(message)}${undoToken?'<button type="button">Desfazer</button>':""}`;
  if(undoToken)toast.querySelector("button").onclick=async()=>{await api("/api/files/move/undo",{method:"POST",headers:{"Content-Type":"application/json","X-Requested-With":"XMLHttpRequest"},body:JSON.stringify({undoToken})});toast.remove();await loadData()};
  setTimeout(()=>toast.remove(),12000);
}

async function uploadFiles(fileList,destination){
  for(const file of [...fileList]){
    let status="queued",message="Aguardando";
    if(!/\.pdf$/i.test(file.name))status="error",message="Selecione um arquivo com extensao .pdf";
    else if(file.size>maxPdfSizeMb*1024*1024)status="error",message=`Arquivo maior que ${maxPdfSizeMb} MB`;
    const item={uid:crypto.randomUUID(),file,status,message,progress:0,destination};queue.push(item);renderUploadItem(item);
  }
  startUploadQueue();
}
function renderUploadItem(item){
  let el=document.querySelector(`[data-upload-id="${item.uid}"]`);
  if(!el){el=document.createElement("div");el.className="upload-item";el.dataset.uploadId=item.uid;el.innerHTML='<div class="upload-item-head"><strong></strong><span></span></div><progress max="100" value="0"></progress><div class="upload-status" aria-live="polite"></div><div class="upload-actions"></div>';document.getElementById("uploadQueue").append(el)}
  el.querySelector("strong").textContent=item.file.name;el.querySelector(".upload-item-head span").textContent=formatSize(item.file.size);el.querySelector("progress").value=item.progress||0;el.querySelector(".upload-status").textContent=item.message;
  const actions=el.querySelector(".upload-actions");actions.innerHTML="";
  if(item.status==="sending"){const b=document.createElement("button");b.textContent="Cancelar";b.onclick=()=>{item.xhr?.abort();item.status="canceled";item.message="Envio cancelado";renderUploadItem(item)};actions.append(b)}
  if(item.status==="error"){const b=document.createElement("button");b.textContent="Tentar novamente";b.onclick=()=>{item.status="queued";item.progress=0;startUploadQueue()};actions.append(b)}
  updateUploadSummary();
}
function updateUploadSummary(){const counts={success:queue.filter(i=>i.status==="success").length,ignored:queue.filter(i=>i.status==="ignored").length,error:queue.filter(i=>i.status==="error").length,canceled:queue.filter(i=>i.status==="canceled").length};document.getElementById("uploadSummary").textContent=`${counts.success} enviados, ${counts.ignored} ignorados, ${counts.error} com erro, ${counts.canceled} cancelados`}
function startUploadQueue(){
  while(running<maxConcurrency){const item=queue.find(i=>i.status==="queued");if(!item)return;sendUpload(item)}
}
function sendUpload(item){
  item.status="sending";item.message="Enviando";renderUploadItem(item);running++;
  const xhr=new XMLHttpRequest();item.xhr=xhr;
  const form=new FormData();form.append("pasta",item.destination||"");form.append("conflito","manter ambos");form.append("files",item.file,item.file.name);
  xhr.open("POST","/api/files/upload",true);xhr.setRequestHeader("X-Requested-With","XMLHttpRequest");
  xhr.upload.onprogress=e=>{if(e.lengthComputable){item.progress=Math.round(e.loaded/e.total*100);item.message=`Enviando ${item.progress}%`;renderUploadItem(item)}};
  xhr.onreadystatechange=()=>{if(xhr.readyState!==4)return;running--;if(xhr.status===200){const body=JSON.parse(xhr.responseText);const result=body.arquivos?.[0];if(result?.sucesso){item.status="success";item.message=result.duplicadoDe?`Enviado — duplicata de ${result.duplicadoDe}`:"Enviado"}else if(result?.ignored){item.status="ignored";item.message="Ignorado"}else{item.status="error";item.message=result?.mensagem||"Erro"}}else if(item.status!=="canceled"){item.status="error";item.message="Erro no envio"}renderUploadItem(item);loadData();startUploadQueue()};
  xhr.onerror=()=>{running--;item.status="error";item.message="Erro de rede";renderUploadItem(item);startUploadQueue()};
  xhr.send(form);
}

document.getElementById("addPdfButton").onclick=()=>document.getElementById("pdfInput").click();
document.getElementById("pdfInput").onchange=e=>{uploadFiles(e.target.files,active.kind==="all"||active.kind==="none"?"":active.value);e.target.value=""};
document.getElementById("dropZone").onclick=()=>document.getElementById("pdfInput").click();
document.getElementById("dropZone").ondragover=e=>{e.preventDefault();e.currentTarget.classList.add("dragover")};
document.getElementById("dropZone").ondragleave=e=>e.currentTarget.classList.remove("dragover");
document.getElementById("dropZone").ondrop=e=>{e.preventDefault();e.currentTarget.classList.remove("dragover");uploadFiles(e.dataTransfer.files,active.kind==="all"||active.kind==="none"?"":active.value)};
window.addEventListener("dragenter",e=>{if(e.dataTransfer?.types?.includes("Files"))document.body.classList.add("drag-window")});
window.addEventListener("dragleave",e=>{if(!e.relatedTarget)document.body.classList.remove("drag-window")});
window.addEventListener("drop",e=>{
  if(!e.dataTransfer?.files?.length)return;
  if(e.target.closest?.("#dropZone,.folder-row"))return;
  e.preventDefault();document.body.classList.remove("drag-window");
  uploadFiles(e.dataTransfer.files,active.kind==="all"||active.kind==="none"?"":active.value);
});

document.getElementById("newFolderButton").onclick=async()=>{const nome=prompt("Nome da nova pasta");if(!nome)return;try{await api("/api/folders",{method:"POST",headers:{"Content-Type":"application/json","X-Requested-With":"XMLHttpRequest"},body:JSON.stringify({nome})});await loadData()}catch(error){showToast(error.message)}};
document.getElementById("newNotebook").onclick=async()=>{const pasta=active.kind==="all"||active.kind==="none"?"":active.value;try{const n=await api("/api/notebooks",{method:"POST",headers:{"Content-Type":"application/json","X-Requested-With":"XMLHttpRequest"},body:JSON.stringify({tipo:"livre",titulo:"Caderno sem titulo",pasta})});location.href="/caderno.html?id="+encodeURIComponent(n.id)}catch(error){showToast(error.message)}};

document.getElementById("importDisciplinesButton").onclick=()=>document.getElementById("importDialog").showModal();
document.getElementById("importCancel").onclick=()=>document.getElementById("importDialog").close();
document.getElementById("disciplineFile").onchange=async e=>{
  const file=e.target.files[0];if(!file)return;
  if(file.size>25*1024*1024){showToast("JSON maior que 25 MB");return}
  const form=new FormData();form.append("backup",file);
  try{const result=await api("/api/disciplines/import/preview",{method:"POST",headers:{"X-Requested-With":"XMLHttpRequest"},body:form});previewItems=result.disciplinas||[];document.getElementById("importPreview").innerHTML=previewItems.map((d,i)=>`<label><input type="checkbox" data-preview="${i}" ${d.selecionada?"checked":""}> <span style="display:inline-block;width:12px;height:12px;background:${escapeHtml(d.cor)}"></span> ${escapeHtml(d.nomeOriginal)} → ${escapeHtml(d.nomePasta)} (${escapeHtml(d.status)})</label>`).join("")}catch(error){showToast(error.message)}
};
document.getElementById("importConfirm").onclick=async()=>{
  const items=previewItems.filter((d,i)=>document.querySelector(`[data-preview="${i}"]`)?.checked).map(d=>({...d,selecionada:true}));
  if(!items.length)return;
  try{
    await api("/api/disciplines/import/commit",{method:"POST",headers:{"Content-Type":"application/json","X-Requested-With":"XMLHttpRequest"},body:JSON.stringify({disciplinas:items})});
    document.getElementById("importDialog").close();
    previewItems=[];
    await loadData();
    showToast("Disciplinas importadas");
  }catch(error){showToast(error.message)}
};

document.getElementById("localFilter").oninput=renderItems;
document.getElementById("sortFiles").onchange=renderItems;
document.getElementById("search").oninput=async e=>{
  const q=e.target.value.trim();if(!q){document.getElementById("results").innerHTML="";return}
  const items=await api("/api/search?q="+encodeURIComponent(q)).catch(()=>[]);
  document.getElementById("results").innerHTML=items.map(r=>`<div><a href="/caderno.html?id=${encodeURIComponent(r.notebookId)}&page=${encodeURIComponent(r.pageId)}">${escapeHtml(r.titulo)} - ${escapeHtml(r.pagina)}</a><small>${escapeHtml(r.snippet)}</small></div>`).join("")||"Sem resultados";
};

const splitter=document.getElementById("librarySplitter"),folderColumn=document.getElementById("folderColumn");
const savedWidth=Number(localStorage.getItem("libraryFolderWidth")||280);
folderColumn.style.width=Math.max(200,Math.min(innerWidth*.4,savedWidth))+"px";
let dragging=false;
splitter.onpointerdown=()=>dragging=true;
window.onpointerup=()=>dragging=false;
window.onpointermove=e=>{
  if(!dragging)return;
  const width=Math.max(200,Math.min(innerWidth*.4,e.clientX));
  folderColumn.style.width=width+"px";localStorage.setItem("libraryFolderWidth",width);
};
splitter.onkeydown=e=>{
  if(!["ArrowLeft","ArrowRight"].includes(e.key))return;
  e.preventDefault();const current=folderColumn.getBoundingClientRect().width;
  const width=Math.max(200,Math.min(innerWidth*.4,current+(e.key==="ArrowRight"?16:-16)));
  folderColumn.style.width=width+"px";localStorage.setItem("libraryFolderWidth",width);
};
document.getElementById("mobileFolders").onclick=()=>folderColumn.classList.toggle("open");
window.addEventListener("keydown",e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="a"&&document.activeElement?.tagName!=="INPUT"){e.preventDefault();for(const item of itemsForFolder())if(item.kind==="pdf")selected.add("pdf:"+item.id);renderItems()}
  if(e.key==="Escape"){selected.clear();folderColumn.classList.remove("open");renderItems()}
});

api("/api/config").then(config=>{
  maxConcurrency=config.uploadConcurrency||2;
  maxPdfSizeMb=config.maxPdfSizeMb||200;
}).catch(()=>{});
loadData();
