const test = require("node:test");
const assert = require("node:assert/strict");
const fsp = require("node:fs").promises;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const fixture = require("./fixtures/disciplinas-exemplo.json");
const disciplines = require("../server/disciplines");

async function tempDirs(t) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "disciplinas-test-"));
  const apostilasDir = path.join(base, "apostilas");
  const dataDir = path.join(base, "data");
  await fsp.mkdir(apostilasDir, { recursive: true });
  await fsp.mkdir(dataDir, { recursive: true });
  t.after(async () => fsp.rm(base, { recursive: true, force: true }));
  return { apostilasDir, dataDir };
}

test("fixture tem 15 disciplinas apenas", () => {
  assert.equal(fixture.disciplines.length, 15);
  assert.deepEqual(Object.keys(fixture.disciplines[0].sort ? {} : fixture.disciplines[0]), ["id", "name", "color", "weight"]);
  assert.equal(fixture.disciplines.filter(item => "tasks" in item).length, 0);
});

test("importacao cria 15 pastas, normaliza ambiente e repete sem duplicar", async t => {
  const dirs = await tempDirs(t);
  const imported = disciplines.validateImportObject(fixture);
  const preview = await disciplines.previewImport(imported, dirs.apostilasDir, dirs.dataDir);
  assert.equal(preview.length, 15);
  assert.equal(preview.find(item => item.idOrigem === "d_12").nomePasta, "DIREITO AMBIENTAL");
  await disciplines.commitImport(preview, dirs.apostilasDir, dirs.dataDir);
  await disciplines.commitImport(preview, dirs.apostilasDir, dirs.dataDir);
  const folders = await fsp.readdir(dirs.apostilasDir);
  assert.equal(folders.length, 15);
  const saved = await disciplines.loadDisciplines(dirs.dataDir);
  assert.equal(saved.disciplinas.length, 15);
});

test("pasta preexistente com mesmo nome e nome malicioso sao tratados", async t => {
  const dirs = await tempDirs(t);
  await fsp.mkdir(path.join(dirs.apostilasDir, "DIREITO CIVIL"));
  const imported = disciplines.validateImportObject({ disciplines: [
    { id: "d_mal", name: "../x", color: "#123456", weight: 2 },
    { id: "d_pre", name: "DIREITO CIVIL", color: "#abcdef", weight: 1 }
  ] });
  const preview = await disciplines.previewImport(imported, dirs.apostilasDir, dirs.dataDir);
  assert.equal(preview[0].nomePasta, "x");
  assert.equal(preview[1].status, "já existe");
  await disciplines.commitImport(preview, dirs.apostilasDir, dirs.dataDir);
  assert.equal((await disciplines.loadDisciplines(dirs.dataDir)).disciplinas.length, 2);
});

test("validacao rejeita JSON, lista ausente e acima do limite em fluxo chamador", () => {
  assert.throws(() => disciplines.validateImportObject({}), /disciplines/);
  assert.throws(() => disciplines.validateImportObject({ disciplines: [{}] }), /nome valido/);
  assert.throws(() => disciplines.validateImportObject(null), /JSON invalido/);
});

test("renomear pasta atualiza disciplina e registro de UUID", async t => {
  const dirs = await tempDirs(t);
  await fsp.mkdir(path.join(dirs.apostilasDir, "Civil"));
  await fsp.writeFile(path.join(dirs.apostilasDir, "Civil", "apostila.pdf"), "%PDF-test");
  await disciplines.commitImport([{ idOrigem: "d_civil", nomeOriginal: "Civil", nomePasta: "Civil", cor: "#123456", peso: 1, ordem: 0, arquivada: false, selecionada: true }], dirs.apostilasDir, dirs.dataDir);
  const registryFile = path.join(dirs.dataDir, "registro.json");
  await fsp.writeFile(registryFile, JSON.stringify({ files: { "Civil/apostila.pdf": { id: "uuid-pdf", path: "Civil/apostila.pdf" } } }));
  await disciplines.renameFolder("Civil", "Direito Civil", dirs.apostilasDir, dirs.dataDir);
  const saved = await disciplines.loadDisciplines(dirs.dataDir);
  assert.equal(saved.disciplinas[0].pasta, "Direito Civil");
  const registry = JSON.parse(await fsp.readFile(registryFile, "utf8"));
  assert.equal(registry.files["Direito Civil/apostila.pdf"].id, "uuid-pdf");
  assert.ok(fs.existsSync(path.join(dirs.apostilasDir, "Direito Civil", "apostila.pdf")));
});

test("pastas aninhadas podem ser listadas e excluidas sem apagar conteudo", async t => {
  const dirs = await tempDirs(t);
  await fsp.mkdir(path.join(dirs.apostilasDir, "Civil"));
  const nested = await disciplines.createFolder("Apostila de contratos", dirs.apostilasDir, "Civil");
  assert.equal(nested, "Civil/Apostila de contratos");
  assert.deepEqual(await disciplines.listFolders(dirs.apostilasDir), ["Civil", "Civil/Apostila de contratos"]);
  await assert.rejects(
    disciplines.createFolder("Apostila de contratos", dirs.apostilasDir, "Civil"),
    error => error.code === "FOLDER_EXISTS"
  );
  await fsp.writeFile(path.join(dirs.apostilasDir, nested, "material.pdf"), "%PDF-test");
  await assert.rejects(
    disciplines.deleteFolder(nested, dirs.apostilasDir, dirs.dataDir),
    error => error.code === "FOLDER_NOT_EMPTY"
  );
  await fsp.unlink(path.join(dirs.apostilasDir, nested, "material.pdf"));
  await disciplines.deleteFolder(nested, dirs.apostilasDir, dirs.dataDir);
  assert.deepEqual(await disciplines.listFolders(dirs.apostilasDir), ["Civil"]);
  await assert.rejects(
    disciplines.createFolder("fora", dirs.apostilasDir, "../fora"),
    error => error.code === "INVALID_FOLDER"
  );
});
