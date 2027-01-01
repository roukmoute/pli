import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { entrer, expect, test } from "./instance.mjs";

test("depuis la recherche, agir sur une plage, une page ou tout sauf un mail", async ({
  page,
  instance,
}) => {
  page.setDefaultTimeout(15000);
  const script = fileURLToPath(new URL("../bench/barre-selection.py", import.meta.url));
  const adresse = execFileSync("python3", ["-B", script, "105"], { encoding: "utf8" }).trim();
  await entrer(page, instance.direct, adresse);
  await page.locator("main [data-fil]").nth(4).waitFor();
  await page.goto(new URL("/recherche?requete=Bulletin&perimetre=reception", instance.direct).href);
  const lignes = page.locator("main [data-resultat]");
  const cases = page.locator("li:has([data-resultat]) input");
  const tout = page.getByRole("checkbox", { name: "Tout sélectionner" });
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  const barre = page.getByRole("toolbar", { name: "Actions sur la sélection" });
  const confirmation = page.locator("[data-confirmation]");
  await expect(tout).toBeEnabled();
  await expect(lignes).toHaveCount(30);
  const depart = await lignes.first().boundingBox();
  await cases.first().click();
  await lignes.nth(1).click({ modifiers: ["Control"] });
  await expect(page.getByText("2 fils sélectionnés")).toBeVisible();
  expect(await lignes.first().boundingBox()).toEqual(depart);
  const palette = await barre.boundingBox();
  expect(palette.y + palette.height).toBeLessThanOrEqual(depart.y);
  await page.keyboard.press("Escape");
  await expect(barre).not.toBeVisible();
  await bouton("Fils affichés").click();
  await expect(page.getByText("30 fils sélectionnés")).toBeVisible();
  await bouton("Plus de résultats").click();
  await expect(lignes).toHaveCount(60);
  await expect(cases.nth(30)).not.toBeChecked();
  await expect(cases.first()).toBeChecked();
  // Les nouveaux résultats rejoignent le mode sélection sans être cochés.
  const ronds = page.locator("li:has([data-resultat]) label span:has(> svg):visible");
  await expect(ronds).toHaveCount(60);
  await expect(ronds.locator("svg:visible")).toHaveCount(30);
  await bouton("Fermer la sélection").click();
  await expect(ronds).toHaveCount(0);

  await lignes.last().focus();
  await page.keyboard.press("x");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(page.getByText("2 fils sélectionnés")).toBeVisible();
  await bouton("Déplacer").click();
  await bouton("Atelier").click();
  await expect(confirmation).toHaveText("2 fils déplacés");
  await expect(tout).toBeEnabled();
  await cases.first().click();
  await expect(page.getByRole("button", { name: /Archiver/ })).toHaveCount(0);
  await bouton("Déplacer").click();
  await bouton("Atelier").click();
  await expect(confirmation).toHaveText("1 fil déplacé");
  await expect(tout).toBeEnabled();
  await lignes.first().focus();
  await page.keyboard.press("Control+a");
  await expect(tout).toBeChecked();
  await expect(page.getByText("102 fils sélectionnés")).toBeVisible();
  await expect(lignes).toHaveCount(30);
  const garde = await lignes.first().getAttribute("data-resultat");
  await cases.first().click();
  await expect(page.getByText("101 fils sélectionnés")).toBeVisible();
  await bouton("Supprimer la sélection").click();
  await expect(confirmation).toHaveText("101 fils mis dans la Corbeille", { timeout: 45_000 });
  await expect(lignes).toHaveCount(1);
  await page.reload();
  await expect(tout).toBeEnabled();
  await expect(lignes).toHaveCount(1);
  await expect(lignes.first()).toHaveAttribute("data-resultat", garde);
  await expect(cases.first()).not.toBeChecked();
});

test("quand deux mails correspondent, supprimer le résultat met les cinq mails du fil à la Corbeille", async ({
  page,
  instance,
}) => {
  const script = fileURLToPath(new URL("../bench/barre-selection.py", import.meta.url));
  const adresse = execFileSync("python3", ["-B", script, "--conversation"], {
    encoding: "utf8",
  }).trim();
  await entrer(page, instance.direct, adresse);
  await page.locator("main [data-fil]").nth(1).waitFor();
  const url = (terme) =>
    new URL(`/recherche?requete=${terme}&perimetre=reception`, instance.direct).href;
  await page.goto(url("azur"));
  await expect(page.getByText("2 lettres trouvées dans ce fil")).toBeVisible();
  await page.getByRole("checkbox", { name: "Sélectionner Rencontre" }).click();
  await expect(page.getByText("1 fil sélectionné")).toBeVisible();
  await page.getByRole("button", { name: "Supprimer la sélection" }).click();
  await expect(page.locator("[data-confirmation]")).toHaveText("1 fil mis dans la Corbeille");
  await expect(page.locator("[data-resultat]")).toHaveCount(0);
  await page.goto(url("Rencontre"));
  await expect(page.getByText(/^Aucun résultat dans/)).toBeVisible();
  await page.goto(url("Bulletin"));
  await expect(page.locator("[data-resultat]")).toHaveCount(1);
  const api = (path) =>
    page.request.get(new URL("/api/v1/" + path, instance.direct).href).then((r) => r.json());
  const corbeille = (await api("folders")).folders.find((d) => d.role === "trash");
  const trouves = await api(`search?requete=Rencontre&perimetre=dossier/${corbeille.id}`);
  expect(trouves.resultats.map((r) => r.trouvees)).toEqual([5]);
});

async function reunir(page, base) {
  const script = fileURLToPath(new URL("../bench/barre-selection.py", import.meta.url));
  const boite = () =>
    execFileSync("python3", ["-B", script, "--conversation"], { encoding: "utf8" }).trim();
  const premiere = boite();
  const seconde = boite();
  await entrer(page, base, premiere);
  const ajout = await page.request.post(base + "/api/v1/accounts", {
    data: { address: seconde, password: seconde },
  });
  expect(ajout.ok()).toBe(true);
  await page.goto(base + "/reception");
  const accueil = page.locator("main [data-fil]").filter({ hasText: /Bulletin|Rencontre/ });
  await expect(accueil).toHaveCount(4);
  return { accueil, premiere, seconde };
}

test("la recherche en Réception retrouve puis retire les fils des deux boîtes réunies", async ({
  page,
  instance,
}) => {
  const { accueil, premiere, seconde } = await reunir(page, instance.direct);
  await page.getByRole("button", { name: "Rechercher", exact: true }).click();
  const champ = page.getByRole("searchbox", { name: "Rechercher dans Réception" });
  await champ.fill("noa");
  await expect(page.locator("header [data-resultat]")).toHaveCount(4);
  await champ.press("Enter");
  const resultats = page.locator("main [data-resultat]");
  await expect(resultats).toHaveCount(4);
  for (const adresse of [premiere, seconde]) {
    await expect(resultats.locator(`small[title="${adresse}"]`)).toHaveCount(2);
  }
  const tout = page.getByRole("checkbox", { name: "Tout sélectionner" });
  await tout.check();
  await expect(page.getByText("4 fils sélectionnés")).toBeVisible();
  await page.getByRole("button", { name: "Supprimer la sélection" }).click();
  await expect(page.locator("[data-confirmation]")).toHaveText("4 fils mis dans la Corbeille");
  await expect(page.getByText(/^Aucun résultat dans/)).toBeVisible();
  await page.getByRole("button", { name: "Effacer la recherche" }).click();
  await expect(page).toHaveURL(/\/reception$/);
  await expect(accueil).toHaveCount(0);
  await page.getByRole("button", { name: "Rechercher", exact: true }).click();
  await page.getByRole("button", { name: "noa", exact: true }).click();
  await expect(page.getByText(/^Aucun résultat dans/)).toBeVisible();
});

test("ouvrir dans la boîte du résultat puis limiter la suppression à cette boîte", async ({
  page,
  instance,
}) => {
  const { premiere, seconde } = await reunir(page, instance.direct);
  await page.goto(instance.direct + "/recherche?requete=noa&perimetre=reception");
  const resultats = page.locator("main [data-resultat]");
  const cible = resultats.filter({ has: page.locator(`small[title="${seconde}"]`) }).first();
  const id = await cible.getAttribute("data-resultat");
  await cible.click();
  await expect(page).toHaveURL(new RegExp("/fil/[^/]+/message/[^?]+\\?boite=" + id.split(":")[0] + "$"));
  await page.getByRole("button", { name: "Retour · Résultats" }).click();
  await expect(resultats).toHaveCount(4);
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  await bouton("Boîtes · Toutes les boîtes").click();
  await bouton(seconde).click();
  await expect(resultats).toHaveCount(2);
  await page.getByRole("checkbox", { name: "Tout sélectionner" }).check();
  await bouton("Supprimer la sélection").click();
  await expect(page.getByText(/^Aucun résultat dans/)).toBeVisible();
  await bouton("Boîtes · " + seconde).click();
  await bouton("Toutes les boîtes").click();
  await expect(resultats).toHaveCount(2);
  await expect(resultats.locator(`small[title="${premiere}"]`)).toHaveCount(2);
});
