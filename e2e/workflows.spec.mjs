import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { test } from "./banc.mjs";

test("la Réception réunie classe les fils dans le workflow de leur propre boîte", async ({ page, banc }) => {
  const [alice, bob] = JSON.parse(execFileSync("python3",
    ["-B", fileURLToPath(new URL("../bench/reception-unifiee.py", import.meta.url)), "preparer"],
    { encoding: "utf8" },
  ));
  await connecter(page, banc.base, alice, alice);
  const ajout = await page.request.post(banc.base + "/api/v1/accounts", {
    data: { address: bob, password: bob },
  });
  expect(ajout.ok()).toBe(true);
  await page.reload();
  const ligne = (texte) => page.locator("main li").filter({has:page.locator("[data-fil]", {hasText:texte})});
  const bleu = ligne("Dossier bleu");
  const vert = ligne("Dossier vert");
  const bouton = (name) => page.getByRole("button",{name,exact:true});
  await vert.getByRole("checkbox").click();
  await bleu.getByRole("checkbox").click();
  await expect(bouton("Workflow")).toBeDisabled();
  await bleu.getByRole("checkbox").click();
  await page.keyboard.press("v");
  const choix = page.getByRole("dialog");
  await expect(choix).toContainText(bob);
  await choix.getByRole("textbox").fill("Facturation");
  await bouton("Enregistrer").click();
  await expect(vert).toContainText("Facturation");
  await expect(bleu).not.toContainText("Facturation");
  await expect(vert.getByRole("checkbox")).not.toBeChecked();

  await bouton("Menu").click();
  await page.getByRole("link",{name:/^Facturation · /}).click();
  const carte = page.getByRole("article");
  await expect(carte).toHaveCount(1);
  await carte.getByText("Dossier vert").click();
  await expect(page.getByRole("link",{name:"Facturation"})).toBeVisible();
  await page.getByRole("combobox",{name:/Facturation/}).selectOption({label:"Retirer du workflow"});
  await expect(page.getByRole("link",{name:"Facturation"})).toHaveCount(0);
  await bouton("Retour · Workflow").click();
  await expect(page.getByRole("heading",{level:1})).toContainText("Facturation");
  await expect(carte).toHaveCount(0);
});
