const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { PDFDocument } = require("pdf-lib");

async function port() { const s=net.createServer(); await new Promise(r=>s.listen(0,"127.0.0.1",r)); const p=s.address().port; await new Promise(r=>s.close(r)); return p; }
async function main() {
  const base=await fs.mkdtemp(path.join(os.tmpdir(),"contrast-e2e-")), apostilas=path.join(base,"apostilas"), data=path.join(base,"data");
  await fs.mkdir(apostilas); await fs.mkdir(data); const p=await port();
  const server=spawn(process.execPath,["server/index.js"],{cwd:path.resolve(__dirname,".."),env:{...process.env,PORT:String(p),APOSTILAS_DIR:apostilas,DATA_DIR:data,COMPRESS_ON_UPLOAD:"false"},stdio:"ignore"});
  const browser=await chromium.launch({headless:true});
  try {
    for(let i=0;i<60;i++){try{if((await fetch(`http://127.0.0.1:${p}/health`)).ok)break}catch{}await new Promise(r=>setTimeout(r,100))}
    const pdf=await PDFDocument.create();pdf.addPage([300,300]).drawText("Contraste");const form=new FormData();form.append("compactar","nao");form.append("files",new Blob([Buffer.from(await pdf.save())],{type:"application/pdf"}),"contraste.pdf");
    const uploaded=await fetch(`http://127.0.0.1:${p}/api/files/upload`,{method:"POST",headers:{"X-Requested-With":"XMLHttpRequest"},body:form}).then(r=>r.json());
    const file=uploaded.arquivos[0];const notebook=await fetch(`http://127.0.0.1:${p}/api/notebooks`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({tipo:"livre",titulo:"Contraste"})}).then(r=>r.json());
    const page=await browser.newPage({viewport:{width:1280,height:900}});const baseUrl=`http://127.0.0.1:${p}`;
    for(const theme of ["light","dark"]){
      await page.goto(baseUrl);await page.evaluate(value=>localStorage.setItem("libraryTheme",value),theme);await page.reload({waitUntil:"networkidle"});
      await page.locator('[data-testid="item-contraste.pdf"] input[type="checkbox"]').check();await page.evaluate(()=>{const bar=document.querySelector("#selectionBar");window.showToast?.("Contraste","token");if(!document.querySelector(".toast")){const t=document.createElement("div");t.className="toast";t.textContent="Mensagem";document.body.append(t)}});
      await assertContrast(page,theme+" biblioteca");
      await page.click("#moveSelected");if(!await page.locator("#moveDialog").isVisible())throw new Error("Mover para nao abriu o dialogo");await page.click("#moveCancel");await page.click("#clearSelection");
      await page.goto(`${baseUrl}/caderno.html?id=${notebook.id}`,{waitUntil:"networkidle"});await page.locator("#editor").fill("Texto legível");await page.waitForFunction(()=>document.querySelector("#status")?.textContent==="Salvo");await assertContrast(page,theme+" caderno");
      for(const command of ["bold","italic","underline"])await page.click(`.toolbar button[data-cmd="${command}"]`);
      const beforeMark=await page.getAttribute("#bookmarkPage","aria-pressed");await page.locator("#bookmarkPage").click();await page.waitForFunction(value=>document.querySelector("#bookmarkPage")?.getAttribute("aria-pressed")!==value,beforeMark);
      const tabCount=await page.locator('#tabs [role="tab"]').count();await page.click("#addPage");await page.waitForFunction(value=>document.querySelectorAll('#tabs [role="tab"]').length===value+1,tabCount);
      await page.click("#addCanvas");if(!await page.locator(".canvas-block").count())throw new Error("Adicionar quadro nao criou o quadro no caderno");
      await page.goto(`${baseUrl}/leitor.html?id=${file.id}`,{waitUntil:"networkidle"});await assertContrast(page,theme+" leitor");
    }
  } finally { await browser.close();server.kill("SIGTERM");await fs.rm(base,{recursive:true,force:true}); }
}
async function assertContrast(page,label){
  const failures=await page.evaluate(()=>{
    const parse=c=>{const m=c.match(/[\d.]+/g)||[];return m.slice(0,3).map(Number)};
    const lum=c=>{const v=parse(c).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4});return .2126*v[0]+.7152*v[1]+.0722*v[2]};
    const visible=e=>!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length)&&getComputedStyle(e).visibility!=="hidden"&&Number(getComputedStyle(e).opacity)>0;
    const result=[];for(const el of document.querySelectorAll("button,a,select,input,[contenteditable]")){if(!visible(el))continue;let bg="rgba(0, 0, 0, 0)",node=el;while(node&&/(rgba?\()/.test(bg)){bg=getComputedStyle(node).backgroundColor;if(!/rgba?\(/.test(bg))break;const nums=bg.match(/[\d.]+/g)||[];if(nums.length>3&&Number(nums[3])===0){node=node.parentElement;continue}break}if(bg.includes("rgba")&&Number((bg.match(/[\d.]+/g)||[])[3]||0)===0)bg="rgb(255, 255, 255)";const fg=getComputedStyle(el).color;const ratio=(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05);if(ratio<4.5)result.push(`${el.tagName.toLowerCase()}#${el.id||""}.${String(el.className||"").replace(/\s+/g,".")} ${ratio.toFixed(2)}:1`)}return result;
  });
  if(failures.length)throw new Error(`${label}: contraste abaixo de 4.5:1\n${failures.join("\n")}`);
}
main().catch(error=>{console.error(error);process.exit(1)});
