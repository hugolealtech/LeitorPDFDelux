const { spawn } = require("node:child_process");
const { chromium } = require("playwright");

main().catch(error => { console.error(error); process.exit(1); });
async function main() {
  const server = spawn(process.execPath, ["server/index.js"], { env: { ...process.env, PORT: "8096", APOSTILAS_DIR: "apostilas", DATA_DIR: "data" }, stdio: "inherit" });
  await new Promise(r => setTimeout(r, 1200));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8096/", { waitUntil: "networkidle" });
  await page.click("#newNotebook");
  await page.waitForLoadState("networkidle");
  await page.fill("#title", "Caderno E2E");
  await page.locator("#editor").fill("Termo pesquisavel");
  await page.waitForTimeout(1200);
  await page.goto("http://127.0.0.1:8096/");
  await page.fill("#search", "pesquisavel");
  await page.waitForTimeout(300);
  if (!(await page.textContent("#results")).includes("Caderno E2E")) throw new Error("Busca E2E falhou");
  await browser.close();
  server.kill("SIGTERM");
  console.log("E2E basico passou");
}
