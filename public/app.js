async function api(path, options={}) {
  const response=await fetch(path,options);
  if(!response.ok) throw new Error((await response.json().catch(()=>({message:"Erro"}))).message);
  return response.status===204?null:response.json();
}
function escapeHtml(s){const e=document.createElement("span");e.textContent=s||"";return e.innerHTML}
async function load(){
  const [files,notebooks]=await Promise.all([api("/api/files"),api("/api/notebooks")]);
  document.getElementById("files").innerHTML=files.map(f=>`<div class="item"><span><a href="/leitor.html?id=${encodeURIComponent(f.id)}">${escapeHtml(f.name)}</a><br><small>${escapeHtml(f.folder)} · ${f.hasNotebook?"Caderno":""} ${f.annotated?"Anotada":""}</small></span></div>`).join("")||"Nenhuma apostila";
  document.getElementById("notebooks").innerHTML=notebooks.filter(n=>n.tipo==="livre").map(n=>`<div class="item"><a href="/caderno.html?id=${encodeURIComponent(n.id)}">${escapeHtml(n.titulo)}</a><button data-delete="${n.id}">Excluir</button></div>`).join("")||"Nenhum caderno livre";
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
load();
