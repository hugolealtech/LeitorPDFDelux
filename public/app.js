async function api(path, options={}) {
  const response=await fetch(path,options);
  if(!response.ok) throw new Error((await response.json().catch(()=>({message:"Erro"}))).message);
  return response.status===204?null:response.json();
}
function escapeHtml(s){const e=document.createElement("span");e.textContent=s||"";return e.innerHTML}
async function load(){
  const [files,notebooks]=await Promise.all([api("/api/files"),api("/api/notebooks")]);
  document.getElementById("files").innerHTML=files.map(f=>`<div class="item ${newFileIds.has(f.id)?"file-new":""}" data-testid="apostila-${escapeHtml(f.id)}"><span><a href="/leitor.html?id=${encodeURIComponent(f.id)}">${escapeHtml(f.name)}</a><a href="/leitor.html?id=${encodeURIComponent(f.id)}"> Abrir</a><br><small>${escapeHtml(f.folder)} · ${f.hasNotebook?"Caderno":""} ${f.annotated?"Anotada":""}</small></span></div>`).join("")||"Nenhuma apostila";
  document.getElementById("notebooks").innerHTML=notebooks.filter(n=>n.tipo==="livre").map(n=>`<div class="item"><a href="/caderno.html?id=${encodeURIComponent(n.id)}">${escapeHtml(n.titulo)}</a><button data-delete="${n.id}">Excluir</button></div>`).join("")||"Nenhum caderno livre";
  const folders=[...new Set(files.map(f=>f.folder).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
  const select=document.getElementById("folderSelect");
  const remembered=localStorage.getItem("uploadFolder")||"";
  select.innerHTML='<option value="">Raiz</option>'+folders.map(folder=>`<option value="${escapeHtml(folder)}">${escapeHtml(folder)}</option>`).join("");
  if(folders.includes(remembered)||remembered==="")select.value=remembered;
}
document.getElementById("newNotebook").onclick=async()=>{
  const n=await api("/api/notebooks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({tipo:"livre",titulo:"Caderno sem titulo"})});
  location.href="/caderno.html?id="+encodeURIComponent(n.id);
};
document.getElementById("notebooks").onclick=async e=>{if(e.target.dataset.delete){if(confirm("Excluir caderno?")){await api("/api/notebooks/"+encodeURIComponent(e.target.dataset.delete),{method:"DELETE"});load()}}};
document.getElementById("search").oninput=async e=>{
  const q=e.target.value.trim();
  if(!q){document.getElementById("results").innerHTML="";return}
  const items=await api("/api/search?q="+encodeURIComponent(q));
  document.getElementById("results").innerHTML=items.map(r=>`<div class="item"><a href="/caderno.html?id=${encodeURIComponent(r.notebookId)}&page=${encodeURIComponent(r.pageId)}">${escapeHtml(r.titulo)} — ${escapeHtml(r.pagina)}</a><small>${escapeHtml(r.snippet)}</small></div>`).join("")||"Sem resultados";
};
document.getElementById("theme").onclick=()=>document.body.classList.toggle("dark");

const newFileIds=new Set();
const queue=[];
let running=0;
let globalPolicy="manter ambos";
let maxConcurrency=Number(localStorage.getItem("uploadConcurrency")||2);
let maxPdfSizeMb=200;
api("/api/config").then(config=>{
  if(config.uploadConcurrency>0)maxConcurrency=config.uploadConcurrency;
  if(config.maxPdfSizeMb>0)maxPdfSizeMb=config.maxPdfSizeMb;
}).catch(()=>{});

function formatSize(bytes){if(bytes<1024)return bytes+" B";if(bytes<1024*1024)return (bytes/1024).toFixed(1)+" KB";return (bytes/1024/1024).toFixed(1)+" MB"}

function folderValue(){const nova=document.getElementById("newFolder").value.trim();return nova||document.getElementById("folderSelect").value}

function updateSummary(){
  const counts={success:queue.filter(i=>i.status==="success").length,ignored:queue.filter(i=>i.status==="ignored").length,error:queue.filter(i=>i.status==="error").length,canceled:queue.filter(i=>i.status==="canceled").length};
  document.getElementById("uploadSummary").textContent=`${counts.success} enviado(s), ${counts.ignored} ignorado(s), ${counts.error} com erro, ${counts.canceled} cancelado(s)`;
}

function renderItem(item){
  let el=document.querySelector(`[data-upload-id="${item.uid}"]`);
  if(!el){
    el=document.createElement("div");el.className="upload-item";el.dataset.uploadId=item.uid;el.dataset.testid="item-envio";
    el.innerHTML=`<div class="upload-item-head"><strong>${escapeHtml(item.file.name)}</strong><span>${formatSize(item.file.size)}</span></div><progress max="100" value="0"></progress><div class="upload-status" aria-live="polite">Aguardando</div><div class="upload-actions"></div>`;
    document.getElementById("uploadQueue").append(el);
  }
  el.querySelector("progress").value=item.progress||0;
  el.querySelector(".upload-status").textContent=item.message||"Aguardando";
  const actions=el.querySelector(".upload-actions");
  actions.innerHTML="";
  if(item.status==="sending"){
    const cancel=document.createElement("button");cancel.type="button";cancel.textContent="Cancelar";cancel.onclick=()=>{item.xhr?.abort();item.status="canceled";item.message="Envio cancelado";renderItem(item);updateSummary()};
    actions.append(cancel);
  }
  if(item.status==="error"){
    const retry=document.createElement("button");retry.type="button";retry.textContent="Tentar novamente";retry.onclick=()=>{item.status="queued";item.progress=0;item.message="Aguardando";renderItem(item);queueStart()};
    actions.append(retry);
  }
  if(item.status==="success"&&item.result?.id){
    const open=document.createElement("a");open.href="/leitor.html?id="+encodeURIComponent(item.result.id);open.textContent=" Abrir";open.style.minHeight="44px";open.style.display="inline-flex";open.style.alignItems="center";actions.append(open);
  }
  updateSummary();
}

function queueStart(){
  while(running<maxConcurrency){
    const item=queue.find(i=>i.status==="queued");
    if(!item)return;
    sendItem(item);
  }
}

function sendItem(item){
  item.status="sending";item.message="Enviando";renderItem(item);running++;
  const xhr=new XMLHttpRequest();item.xhr=xhr;
  const folder=folderValue();
  localStorage.setItem("uploadFolder",folder);
  const form=new FormData();form.append("pasta",folder);form.append("conflito",item.policy||globalPolicy);form.append("files",item.file,item.file.name);
  xhr.open("POST","/api/files/upload",true);xhr.setRequestHeader("X-Requested-With","XMLHttpRequest");
  xhr.upload.onprogress=e=>{if(e.lengthComputable){item.progress=Math.round(e.loaded/e.total*100);item.message=`Enviando ${item.progress}%`;renderItem(item)}};
  xhr.onreadystatechange=()=>{
    if(xhr.readyState!==4)return;
    running--;
    if(xhr.status===200){
      let body;try{body=JSON.parse(xhr.responseText)}catch(e){body=null}
      const fileResult=body?.arquivos?.[0];
      if(fileResult?.sucesso){item.status="success";item.result=fileResult;item.message=fileResult.duplicadoDe?`Enviado — possível duplicata de ${fileResult.duplicadoDe}`:"Enviado";if(fileResult.id)newFileIds.add(fileResult.id)}
      else if(fileResult?.ignored){item.status="ignored";item.message=fileResult.mensagem||"Arquivo ignorado"}
      else{item.status="error";item.message=fileResult?.mensagem||"Falha no envio"}
      renderItem(item);load();queueStart();
    }else if(item.status==="canceled"){running=Math.max(0,running)}
    else{let body=null;try{body=JSON.parse(xhr.responseText)}catch(e){}item.status="error";item.message=body?.message||body?.arquivos?.[0]?.mensagem||"Erro no envio";renderItem(item);queueStart()}
  };
  xhr.onerror=()=>{running--;item.status="error";item.message="Erro de rede";renderItem(item);queueStart()};
  xhr.onabort=()=>{running=Math.max(0,running-1)};
  xhr.send(form);
}

function conflictDialog(names){
  return new Promise(resolve=>{
    const dialog=document.getElementById("conflictDialog");
    document.getElementById("conflictMessage").textContent=`Já existe arquivo com o mesmo nome: ${names.join(", ")}`;
    dialog.returnValue="";
    dialog.showModal();
    const confirm=document.getElementById("conflictConfirm");
    const cancel=document.getElementById("conflictCancel");
    const finish=value=>{
      confirm.onclick=null;cancel.onclick=null;
      if(value==="confirm"){
        const policy=dialog.querySelector('input[name="conflictPolicy"]:checked').value;
        const applyAll=document.getElementById("applyAll").checked;
        dialog.close("confirm");resolve({policy,applyAll});
      }else{dialog.close("cancel");resolve(null)}
    };
    confirm.onclick=()=>finish("confirm");cancel.onclick=()=>finish("cancel");
  });
}

async function addFiles(fileList){
  const files=[...fileList];
  if(!files.length)return;
  const folder=folderValue();
  api("/api/files").then(existing=>{
    const conflicts=files.filter(f=>/\.pdf$/i.test(f.name)&&existing.some(e=>e.folder===folder&&e.name.toLocaleLowerCase("pt-BR")===f.name.toLocaleLowerCase("pt-BR"))).map(f=>f.name);
    if(conflicts.length){
      conflictDialog(conflicts).then(choice=>{
        if(!choice){enqueue(files.filter(f=>!conflicts.includes(f.name)),"manter ambos");return}
        if(choice.applyAll){enqueue(files,choice.policy);return}
        const conflicted=files.filter(f=>conflicts.includes(f.name));
        const other=files.filter(f=>!conflicts.includes(f.name));
        if(other.length)enqueue(other,"manter ambos");
        if(conflicted.length)enqueue(conflicted,choice.policy);
      });
    }else enqueue(files,"manter ambos");
  }).catch(()=>enqueue(files,"manter ambos"));
}

function enqueue(files,policy){
  globalPolicy=policy;
  for(const file of files){
    let status="queued",message="Aguardando";
    if(!/\.pdf$/i.test(file.name)){status="error";message="Selecione um arquivo com extensao .pdf"}
    else if(file.size>maxPdfSizeMb*1024*1024){status="error";message=`Arquivo maior que ${maxPdfSizeMb} MB`}
    const item={uid:crypto.randomUUID(),file,status,message,progress:0,policy};
    queue.push(item);renderItem(item);
  }
  queueStart();
}

const input=document.getElementById("pdfInput"),button=document.getElementById("addPdfButton"),drop=document.getElementById("dropZone");
button.onclick=()=>input.click();
drop.onclick=()=>input.click();
drop.onkeydown=e=>{if(e.key==="Enter"||e.key===" ") {e.preventDefault();input.click()}};
input.onchange=()=>{addFiles(input.files);input.value=""};

let dragDepth=0;
window.addEventListener("dragenter",e=>{e.preventDefault();dragDepth++;document.body.classList.add("drag-window")});
window.addEventListener("dragover",e=>e.preventDefault());
window.addEventListener("dragleave",e=>{e.preventDefault();dragDepth--;if(dragDepth<=0)document.body.classList.remove("drag-window")});
window.addEventListener("drop",e=>{e.preventDefault();dragDepth=0;document.body.classList.remove("drag-window");addFiles(e.dataTransfer.files)});

load();
