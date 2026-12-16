const test = require("node:test");
const assert = require("node:assert/strict");
const { stripHtml } = require("../server/notebooks");
const { etag } = require("../server/storage");

test("stripHtml remove HTML e normaliza texto", () => {
  assert.equal(stripHtml("<p>Olá&nbsp;<b>mundo</b></p>"), "Olá mundo");
});

test("etag varia com o conteudo", () => {
  assert.notEqual(etag(Buffer.from("a")), etag(Buffer.from("b")));
});
