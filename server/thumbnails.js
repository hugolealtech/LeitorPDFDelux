const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const pending = [];
let active = false;
function queue(task) {
  return new Promise((resolve, reject) => { pending.push({ task, resolve, reject }); drain(); });
}
async function drain() {
  if (active) return;
  const item = pending.shift(); if (!item) return;
  active = true;
  try { item.resolve(await item.task()); } catch (error) { item.reject(error); }
  finally { active = false; drain(); }
}
function renderThumbnail(pdfPath, outputPath) {
  return new Promise((resolve, reject) => {
    const args = ["-dSAFER", "-dBATCH", "-dNOPAUSE", "-dQUIET", "-sDEVICE=jpeg", "-dJPEGQ=75", "-dFirstPage=1", "-dLastPage=1", "-r35", "-dTextAlphaBits=4", "-dGraphicsAlphaBits=4", `-sOutputFile=${outputPath}`, pdfPath];
    const child = spawn("gs", args, { stdio: "ignore" });
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error("Falha ao gerar miniatura")); });
  });
}
async function getThumbnail({ id, pdfPath, dataDir }) {
  return queue(async () => {
    const dir = path.join(dataDir, "miniaturas");
    await fsp.mkdir(dir, { recursive: true });
    const jpg = path.join(dir, `${id}.jpg`), meta = path.join(dir, `${id}.json`);
    const stat = await fsp.stat(pdfPath);
    const key = { size: stat.size, mtimeMs: stat.mtimeMs };
    try {
      const old = JSON.parse(await fsp.readFile(meta, "utf8"));
      if (old.size === key.size && old.mtimeMs === key.mtimeMs) {
        const bytes = await fsp.readFile(jpg);
        return { bytes, etag: `"${crypto.createHash("sha256").update(bytes).digest("hex")}"` };
      }
    } catch (error) {}
    const temp = `${jpg}.${process.pid}.tmp`;
    try {
      await renderThumbnail(pdfPath, temp);
      const bytes = await fsp.readFile(temp);
      if (bytes.subarray(0, 2).toString("hex") !== "ffd8") throw new Error("Ghostscript nao gerou JPEG");
      await fsp.rename(temp, jpg);
      await fsp.writeFile(meta, JSON.stringify(key), { mode: 0o600 });
      return { bytes, etag: `"${crypto.createHash("sha256").update(bytes).digest("hex")}"` };
    } finally { await fsp.rm(temp, { force: true }).catch(() => {}); }
  });
}
async function removeThumbnail(id, dataDir) {
  const dir = path.join(dataDir, "miniaturas");
  await Promise.all([fsp.rm(path.join(dir, `${id}.jpg`), { force: true }), fsp.rm(path.join(dir, `${id}.json`), { force: true })]);
}
module.exports = { getThumbnail, removeThumbnail };
