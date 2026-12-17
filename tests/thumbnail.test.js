const test=require("node:test");const assert=require("node:assert/strict");const fs=require("node:fs/promises");const os=require("node:os");const path=require("node:path");const {getThumbnail,removeThumbnail}=require("../server/thumbnails");
test("miniatura usa cache, regenera quando PDF muda e permite limpeza",async t=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),"thumbnail-test-")),bin=path.join(base,"bin"),dataDir=path.join(base,"data"),pdfPath=path.join(base,"file.pdf"),counter=path.join(base,"count");await fs.mkdir(bin);await fs.mkdir(dataDir);await fs.writeFile(pdfPath,"pdf-one");await fs.writeFile(counter,"");
 const gs=path.join(bin,"gs"),script=`#!/bin/sh\nfor arg in "$@"; do case "$arg" in -sOutputFile=*) out="\${arg#-sOutputFile=}";; esac; done\nprintf '\\377\\330\\377\\331' > "$out"\nprintf x >> '${counter}'\n`;
 await fs.writeFile(gs,script,{mode:0o755});const oldPath=process.env.PATH;process.env.PATH=`${bin}${path.delimiter}${oldPath||""}`;t.after(async()=>{process.env.PATH=oldPath;await fs.rm(base,{recursive:true,force:true})});
 const args={id:"test-id",pdfPath,dataDir};const first=await getThumbnail(args),second=await getThumbnail(args);assert.deepEqual(first.bytes,second.bytes);assert.equal((await fs.readFile(counter,"utf8")).length,1);assert.equal(first.bytes.subarray(0,2).toString("hex"),"ffd8");
 await new Promise(r=>setTimeout(r,5));await fs.writeFile(pdfPath,"pdf-two-larger");const third=await getThumbnail(args);assert.ok(third.etag);assert.equal((await fs.readFile(counter,"utf8")).length,2);
 await removeThumbnail(args.id,dataDir);await assert.rejects(fs.stat(path.join(dataDir,"miniaturas","test-id.jpg")),{code:"ENOENT"});
});

test("rota HTTP de miniatura usa 404 padronizado para ID inexistente",async t=>{
 const {app}=require("../server/index");const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const response=await fetch(`http://127.0.0.1:${server.address().port}/api/files/00000000-0000-4000-8000-000000000000/thumbnail`);
 assert.equal(response.status,404);assert.ok((await response.json()).code);
});
