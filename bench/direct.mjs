import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {connecter,ouvrirNavigateur} from "./navigateur.mjs";

const base=process.argv[2];
const cwd=fileURLToPath(new URL(".",import.meta.url));
const python=(...args)=>execFileSync("python3",["-B",...args],{cwd,encoding:"utf8"}).trim();
const adresse=python("brouillons.py","--preparer");
function arriver(objet,expediteur="atelier@recette.test") {
  python("-c","import sys; from screener import deliver; deliver(sys.argv[1],[sys.argv[2]],sender=sys.argv[3])",adresse,objet,expediteur);
}
const navigateur=await ouvrirNavigateur();
try {
  const contexte=await navigateur.newContext();
  let connexions=0;
  contexte.on("request",r=>{if(new URL(r.url()).pathname==="/api/v1/events") connexions++;});
  const page=await contexte.newPage();
  await connecter(page,base,adresse,adresse);
  await page.getByRole("button",{name:/Fil A/}).waitFor();
  const onglets=[page];
  for(let n=0;n<2;n++){
    const p=await contexte.newPage(); await p.goto(new URL("/reception",base).href,{waitUntil:"domcontentloaded"});
    await p.getByRole("button",{name:/Fil A/}).waitFor(); onglets.push(p);
  }
  arriver("Présentation");
  const compteur=(p,n)=>p.getByRole("button",{name:new RegExp(`Nouveaux expéditeurs\\s+${n}$`)});
  await Promise.all(onglets.map(p=>compteur(p,1).waitFor({timeout:12000})));
  const api=new URL("/api/v1/screener/decisions",base);
  const entree=new URL(api);entree.searchParams.set("adresse","atelier@recette.test");
  const decision=await (await page.request.get(entree.href)).json();
  const reponse=await page.request.post(api.href,{data:{adresse:"atelier@recette.test",decision:"accepte",destination:"reception",revision_attendue:decision.revision}});
  assert.equal(reponse.status(),200);
  await Promise.all(onglets.map(p=>p.getByRole("button",{name:/Présentation/}).waitFor()));
  arriver("Lettre en direct");
  await Promise.all(onglets.map(p=>p.getByRole("button",{name:/Lettre en direct/}).waitFor()));
  const avant=await (await page.request.get(new URL("/api/v1/views/reception",base).href)).json();
  arriver("Lettre à trier","nouveau@recette.test");
  await Promise.all(onglets.map(p=>compteur(p,1).waitFor()));
  for(const p of onglets) assert.equal(await p.getByRole("button",{name:/Lettre à trier/}).count(),0);
  const apres=await (await page.request.get(new URL("/api/v1/views/reception",base).href)).json();
  assert.deepEqual(apres.compteurs,avant.compteurs);
  assert.equal(apres.compteurs.reception,3);
  const visibles=await Promise.all(onglets.map(p=>p.getByRole("button",{name:/Lettre en direct/}).count()));
  console.log(JSON.stringify({connexions,onglets:visibles.reduce((a,b)=>a+b,0),attente:apres.expediteurs_en_attente}));
} finally {await navigateur.close();}
