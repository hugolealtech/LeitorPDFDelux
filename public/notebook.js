let notebook, currentPage, timer, saving=false;
const params=new URLSearchParams(location.search);
const id=params.get("id");
const editor=document.getElementById("editor"),tabs=document.getElementById("tabs"),statusEl=document.getElementById("status");

async function api(path,options={}){const r=await fetch(path,options);if(!r.ok){const b=await r.json().catch(()=>({message:"Erro"}));throw b}return r.status===204?null:r.json()}
async function load(){notebook=await api("/api/notebooks/"+encodeURIComponent(id));const wanted=params.get("page");currentPage=notebook.paginas.find(p=>p.id===wanted)||notebook.paginas[0]||createPage();render()}
function createPage(){const p={id:crypto.randomUUID(),titulo:"Pagina "+(notebook.paginas.length+1),html:"",quadros:{}};notebook.paginas.push(p);return p}
function render(){
 document.getElementById("title").value=notebook.titulo;
 tabs.innerHTML=notebook.paginas.map(p=>`<button class="tab ${p===currentPage?"active":""}" data-page="${p.id}" title="Duplo clique para renomear">${escapeHtml(p.titulo)}</button>`).join("")+(notebook.paginas.length>1?'<button id="deletePage">Excluir pagina</button>':"");
 editor.innerHTML=DOMPurify.sanitize(currentPage.html||"",{ALLOWED_TAGS:["b","strong","i","em","u","h1","h2","h3","p","div","br","ul","ol","li","span","blockquote","a","mark","canvas"],ALLOWED_ATTR:["href","style","data-page","class"]});
 Object.entries(currentPage.quadros||{}).forEach(([qid,q])=>insertCanvas(qid,q));
}
function escapeHtml(s){const e=document.createElement("span");e.textContent=s||"";return e.innerHTML}
function schedule(){clearTimeout(timer);statusEl.textContent="Salvando...";currentPage.html=DOMPurify.sanitize(editor.innerHTML,{ALLOWED_TAGS:["b","strong","i","em","u","h1","h2","h3","p","div","br","ul","ol","li","span","blockquote","a","mark","canvas"],ALLOWED_ATTR:["href","style","data-page","class"]});timer=setTimeout(save,800)}
async function save(){
 if(saving)return;
 saving=true;
 try{const saved=await api("/api/notebooks/"+encodeURIComponent(id),{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(notebook)});notebook=saved;statusEl.textContent="Salvo";saving=false}
 catch(e){saving=false;statusEl.textContent="Erro";if(e.code==="VERSION_CONFLICT"&&confirm("Conflito de versao. Recarregar e perder esta edicao local?"))load();else setTimeout(save,3000)}
}
document.querySelector(".toolbar").onclick=e=>{
 const b=e.target.closest("button");if(!b)return;
 if(b.dataset.cmd){document.execCommand(b.dataset.cmd,false,b.dataset.value||null);schedule()}
 if(b.dataset.highlight){document.execCommand("hiliteColor",false,b.dataset.highlight);schedule()}
};
document.getElementById("removeHighlight").onclick=()=>{document.execCommand("removeFormat");schedule()};
document.getElementById("addPage").onclick=()=>{schedule();currentPage=createPage();render()}
document.getElementById("print").onclick=()=>print();
document.getElementById("addCanvas").onclick=()=>{const qid=crypto.randomUUID();currentPage.quadros[qid]={altura:180,tracos:[]};insertCanvas(qid,currentPage.quadros[qid]);schedule()};
tabs.onclick=e=>{
 const tab=e.target.closest("[data-page]");
 if(tab){schedule();currentPage=notebook.paginas.find(p=>p.id===tab.dataset.page)||currentPage;render()}
 if(e.target.id==="deletePage"&&confirm("Excluir esta pagina?")){notebook.paginas=notebook.paginas.filter(p=>p!==currentPage);currentPage=notebook.paginas[0];render();schedule()}
};
tabs.ondblclick=e=>{const tab=e.target.closest("[data-page");if(!tab)return;const p=notebook.paginas.find(x=>x.id===tab.dataset.page);const name=prompt("Nome da pagina",p.titulo);if(name){p.titulo=name;render();schedule()}};
editor.oninput=schedule;
editor.onclick=e=>{const mark=e.target.closest(".page-mark");if(mark){e.preventDefault();window.parent?.postMessage({type:"goToPdfPage",page:Number(mark.dataset.page)}, "*")}};
document.getElementById("title").oninput=e=>{notebook.titulo=e.target.value;schedule()};
window.addEventListener("beforeunload",()=>{if(statusEl.textContent==="Salvando...")save()});

function insertCanvas(qid,q){
 const wrap=document.createElement("div");wrap.className="canvas-block";wrap.dataset.quadro=qid;
 wrap.innerHTML='<div class="canvas-tools"><select class="tool"><option value="pen">Caneta</option><option value="highlight">Marca-texto livre</option><option value="circle">Circulo</option><option value="arrow">Seta</option><option value="eraser">Borracha</option></select><input class="color" type="color" value="#202020"><button class="undo">Desfazer</button><button class="clear">Limpar</button></div><canvas></canvas>';
 editor.append(wrap);const canvas=wrap.querySelector("canvas");setupCanvas(canvas,q,wrap);
}
function setupCanvas(canvas,q,wrap){
 canvas.height=q.altura;let drawing=false,lastPen=false,tool="pen",points=[],history=[];
 const ctx=canvas.getContext("2d");function redraw(){canvas.width=canvas.clientWidth*devicePixelRatio;canvas.height=q.altura*devicePixelRatio;ctx.scale(devicePixelRatio,devicePixelRatio);for(const t of q.tracos)drawTrace(t)}
 function point(e){const r=canvas.getBoundingClientRect();return{x:(e.clientX-r.left)*(canvas.width/r.width)/devicePixelRatio,y:(e.clientY-r.top)*(canvas.height/r.height)/devicePixelRatio,p:e.pressure||1}}
 function drawTrace(t){ctx.beginPath();ctx.strokeStyle=t.cor;ctx.lineWidth=t.tool==="highlight"?12:t.largura||2;ctx.globalAlpha=t.tool==="highlight"?0.35:1;ctx.lineCap="round";ctx.lineJoin="round";if(t.tool==="circle"&&t.points.length>1){const a=t.points[0],b=t.points[t.points.length-1];ctx.beginPath();ctx.ellipse((a.x+b.x)/2,(a.y+b.y)/2,Math.abs(b.x-a.x)/2,Math.abs(b.y-a.y)/2,0,0,Math.PI*2)}else if(t.tool==="arrow"&&t.points.length>1){const a=t.points[0],b=t.points[t.points.length-1];ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y)}else{ctx.moveTo(t.points[0]?.x||0,t.points[0]?.y||0);t.points.slice(1).forEach(p=>ctx.lineTo(p.x,p.y))}ctx.stroke();ctx.globalAlpha=1}
 canvas.addEventListener("pointerdown",e=>{if(e.pointerType==="touch"&&lastPen)return;drawing=true;tool=wrap.querySelector(".tool").value;points=[point(e)];lastPen=e.pointerType==="pen";history=q.tracos.length});
 canvas.addEventListener("pointermove",e=>{if(!drawing)return;if(e.pointerType==="touch"&&lastPen)return;points.push(point(e));const tmp={tool,cor:wrap.querySelector(".color").value,largura:Math.max(1,(e.pressure||1)*3),points:[...points]};redraw();drawTrace(tmp)});
 canvas.addEventListener("pointerup",()=>{if(!drawing)return;drawing=false;const t={tool,cor:wrap.querySelector(".color").value,largura:2,points};if(tool==="eraser"){q.tracos=[]}else q.tracos.push(t);redraw();schedule()});
 wrap.querySelector(".undo").onclick=()=>{q.tracos.pop();redraw();schedule()};
 wrap.querySelector(".clear").onclick=()=>{q.tracos=[];redraw();schedule()};
 redraw();
}
window.addEventListener("message",e=>{if(e.data?.type==="markPage"){const a=`<a class="page-mark" href="#" data-page="${e.data.page}" onclick="parent.postMessage({type:'goToPdfPage',page:${e.data.page}},'*');return false">Página ${e.data.page}</a>`;editor.insertAdjacentHTML("beforeend",a);schedule()}});
window.parent?.postMessage({type:"pageChangedReady"},"*");
load();
