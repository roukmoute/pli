import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const api = (path) => new URL("/api/v1" + path, base).href;
const sonde = fileURLToPath(new URL("./reception-unifiee.py", import.meta.url));
const [alice, bob] = JSON.parse(execFileSync("python3", ["-B", sonde, "pages"], {encoding:"utf8"}));
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage();
  await connecter(page, base, alice, alice);
  assert.equal((await page.request.post(api("/accounts"), {data:{address:bob,password:bob}})).status(),200);
  const url = api("/views/reception?unifiee=1");
  const fin = Date.now() + 45000;
  let initiale;
  do {
    initiale = await (await page.request.get(url)).json();
    if (initiale.total === 96) break;
    await pause(150);
  } while (Date.now() < fin);
  assert.equal(initiale.total,96);
  await page.goto(new URL("/reception",base).href);
  const compter = (n) => page.waitForFunction(n => document.querySelectorAll("main [data-fil]").length === n, n);
  const lignes = page.locator("main [data-fil]");
  await compter(30);
  const tranche = await lignes.count();
  for (const n of [60,90]) {
    await page.getByRole("button",{name:"Afficher les fils suivants"}).evaluate(b=>b.click());
    await compter(n);
  }
  const visibles = await lignes.evaluateAll(rows=>new Set(rows.map(r=>r.dataset.fil)).size);
  const cible = initiale.nouveaux[0];
  const id = String(cible.compte) + ":" + cible.id;
  let pages = 0;
  page.on("request",r=>{if(r.url().startsWith(url)) pages++;});
  const changement = page.waitForResponse(async r=>{
    if (r.url() !== api("/views/reception/changements") || !r.ok()) return false;
    const lot = await r.json();
    return lot.modifies.some(f=>f.compte===cible.compte && f.id===cible.id && !f.non_lu);
  });
  const operation = await page.request.post(api("/operations"),{
    headers:{"X-Pli-Compte":String(cible.compte)},
    data:{id:randomUUID(),type:"lu",vue:"reception",cibles:[cible.id]}
  });
  assert.equal(operation.status(),200);
  const lot = await (await changement).json();
  await page.waitForFunction(id=>[...document.querySelectorAll('[data-section="deja_vus"] [data-fil]')].some(r=>r.dataset.fil===id),id);
  assert.equal(await lignes.count(),visibles);
  console.log(JSON.stringify({tranche,visibles,resumes:lot.modifies.length+lot.suivants.length,pages}));
} finally {
  await navigateur.close();
}
