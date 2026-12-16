const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs").promises;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const moves = require("../server/moves");

async function setup(t) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "moves-test-"));
  const apostilasDir = path.join(base, "apostilas");
  const dataDir = path.join(base, "data");
  await fsp.mkdir(path.join(apostilasDir, "Civil"), { recursive: true });
  await fsp.mkdir(path.join(apostilasDir, "Penal"), { recursive: true });
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.writeFile(path.join(apostilasDir, "Civil", "apostila.pdf"), "%PDF-1.4\nmovida");
  await fsp.writeFile(path.join(dataDir, "registro.json"), JSON.stringify({ files: {
    "Civil/apostila.pdf": { id: "uuid-apostila", path: "Civil/apostila.pdf" }
  } }));
  t.after(async () => fsp.rm(base, { recursive: true, force: true }));
  return { base, apostilasDir, dataDir };
}

test("mover um PDF atualiza UUID e desfazer restaura", async t => {
  const dirs = await setup(t);
  const moved = await moves.moveFiles({ ids: ["uuid-apostila"], destination: "Penal", policy: "manter ambos", ...dirs });
  assert.equal(moved.arquivos[0].sucesso, true);
  assert.ok(fs.existsSync(path.join(dirs.apostilasDir, "Penal", "apostila.pdf")));
  const registry = JSON.parse(await fsp.readFile(path.join(dirs.dataDir, "registro.json"), "utf8"));
  assert.equal(registry.files["Penal/apostila.pdf"].id, "uuid-apostila");
  const undone = await moves.undoMove({ undoToken: moved.undoToken, apostilasDir: dirs.apostilasDir, dataDir: dirs.dataDir });
  assert.equal(undone.arquivos[0].sucesso, true);
  assert.ok(fs.existsSync(path.join(dirs.apostilasDir, "Civil", "apostila.pdf")));
});

test("conflitos manter ambos, substituir, ignorar", async t => {
  const dirs = await setup(t);
  await fsp.writeFile(path.join(dirs.apostilasDir, "Penal", "apostila.pdf"), "%PDF-1.4\nexistente");
  const both = await moves.moveFiles({ ids: ["uuid-apostila"], destination: "Penal", policy: "manter ambos", ...dirs });
  assert.equal(both.arquivos[0].nomeFinal, "apostila (2).pdf");
  await fsp.writeFile(path.join(dirs.apostilasDir, "Civil", "apostila.pdf"), "%PDF-1.4\nignore");
  const registryReset = JSON.parse(await fsp.readFile(path.join(dirs.dataDir, "registro.json"), "utf8"));
  registryReset.files["Civil/apostila.pdf"] = { id: "uuid-apostila", path: "Civil/apostila.pdf" };
  delete registryReset.files["Penal/apostila (2).pdf"];
  await fsp.writeFile(path.join(dirs.dataDir, "registro.json"), JSON.stringify(registryReset));
  const ignored = await moves.moveFiles({ ids: ["uuid-apostila"], destination: "Penal", policy: "ignorar", ...dirs });
  assert.equal(ignored.arquivos[0].ignorado, true);
  await fsp.writeFile(path.join(dirs.apostilasDir, "Civil", "apostila.pdf"), "%PDF-1.4\nsubstituir");
  const registryBefore = JSON.parse(await fsp.readFile(path.join(dirs.dataDir, "registro.json"), "utf8"));
  registryBefore.files["Civil/apostila.pdf"] = { id: "uuid-apostila", path: "Civil/apostila.pdf" };
  await fsp.writeFile(path.join(dirs.dataDir, "registro.json"), JSON.stringify(registryBefore));
  const substituted = await moves.moveFiles({ ids: ["uuid-apostila"], destination: "Penal", policy: "substituir", ...dirs });
  assert.equal(substituted.arquivos[0].sucesso, true);
  const backups = await fsp.readdir(path.join(dirs.dataDir, "backups", "uuid-apostila"));
  assert.ok(backups.length >= 1);
});

test("destino invalido e origem ocupada sao recusados", async t => {
  const dirs = await setup(t);
  await assert.rejects(moves.moveFiles({ ids: ["uuid-apostila"], destination: "../fora", ...dirs }), error => error.code === "INVALID_DESTINATION");
  const moved = await moves.moveFiles({ ids: ["uuid-apostila"], destination: "Penal", ...dirs });
  await fsp.writeFile(path.join(dirs.apostilasDir, "Civil", "apostila.pdf"), "ocupado");
  const result = await moves.undoMove({ undoToken: moved.undoToken, apostilasDir: dirs.apostilasDir, dataDir: dirs.dataDir });
  assert.equal(result.arquivos[0].sucesso, false);
  assert.equal(result.arquivos[0].codigo, "UNDO_ORIGIN_OCCUPIED");
});
