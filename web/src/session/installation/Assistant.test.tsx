import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../../tests/reponse-retenue";
import Assistant from "./Assistant";
import Invitations from "./Invitations";

const adresse = "alice@recette.test";
const etat = { premiere: true, banc: false, code_requis: false, adresse: null };
function preparer(reponse: object = etat) {
  const appeler = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(reponse));
  vi.stubGlobal("fetch", appeler);
  const ouvrir = vi.fn();
  const vue = render(() => (
    <Assistant
      invitation={"adresse" in reponse && reponse.adresse ? "jeton" : null}
      ouvrir={ouvrir}
    />
  ));
  const clic = async (name: string) =>
    fireEvent.click(await vue.findByRole("button", { name }));
  const saisir = async (nom: string, value: string) =>
    fireEvent.input(await vue.findByLabelText(nom), { target: { value } });
  return { appeler, ouvrir, vue, clic, saisir };
}

it("vérifie chaque champ, garde les choix en revenant et n’envoie les secrets qu’à la fin", async () => {
  const { appeler, ouvrir, vue, clic, saisir } = preparer();
  await clic("Commencer");
  const progression = () =>
    Array.from(vue.container.querySelectorAll("[data-actif]"), (element) =>
      element.getAttribute("data-actif"),
    );
  expect(progression()).toEqual(["true", "false", "false"]);
  const nom = vue.getByLabelText("Pour commencer, quel est votre nom ?");
  expect(nom).toHaveProperty("maxLength", 100);
  await waitFor(() => expect(document.activeElement).toBe(nom));
  fireEvent.input(nom, { target: { value: "   " } });
  await clic("Suivant");
  expect((await vue.findByRole("alert")).textContent).toContain(
    "Indiquez votre nom.",
  );
  expect(nom).toHaveProperty("value", "   ");
  await saisir("Pour commencer, quel est votre nom ?", " Alice ");
  await clic("Suivant");
  expect(await vue.findByText(/Utilisez une adresse/)).toBeTruthy();
  expect(progression()).toEqual(["false", "true", "false"]);
  await saisir("Quelle est votre adresse mail ?", "incorrect");
  await clic("Suivant");
  expect((await vue.findByRole("alert")).textContent).toContain(
    "adresse mail valide",
  );
  await saisir("Quelle est votre adresse mail ?", adresse);
  await clic("Suivant");
  const hote = await vue.findByLabelText("Serveur IMAP");
  expect(progression()).toEqual(["false", "false", "true"]);
  expect(hote).toHaveProperty("placeholder", "imap.recette.test");
  expect(hote.getAttribute("spellcheck")).toBe("false");
  const port = () => vue.getByLabelText("Port") as HTMLInputElement;
  const tls = () => vue.getByLabelText("Chiffrement") as HTMLSelectElement;
  await saisir("Serveur IMAP", "imap.exemple.test");
  expect(port().value).toBe("993");
  fireEvent.change(tls(), { target: { value: "starttls" } });
  expect(port().value).toBe("143");
  fireEvent.change(tls(), { target: { value: "implicit" } });
  expect(port().value).toBe("993");
  await saisir("Mot de passe de la boîte", "reception");
  await clic("Suivant");
  await saisir("Serveur SMTP", "smtp.exemple.test");
  expect(port().value).toBe("587");
  fireEvent.change(tls(), { target: { value: "implicit" } });
  expect(port().value).toBe("465");
  await saisir("Port", "2465");
  fireEvent.change(tls(), { target: { value: "starttls" } });
  expect(port().value).toBe("2465");
  await clic("← Retour");
  await vue.findByLabelText("Serveur IMAP");
  expect(port().value).toBe("993");
  await clic("Suivant");
  await vue.findByLabelText("Serveur SMTP");
  expect(port().value).toBe("2465");
  fireEvent.click(vue.getByRole("checkbox"));
  await clic("Vérifier et ouvrir Pli");
  expect((await vue.findByRole("alert")).textContent).toContain("Complétez");
  await saisir("Identifiant SMTP", "identifiant");
  await saisir("Mot de passe SMTP", "envoi");
  expect(appeler).toHaveBeenCalledTimes(1);
  appeler.mockResolvedValueOnce(
    Response.json({ code: "smtp_refuse", message: "refus" }, { status: 422 }),
  );
  await clic("Vérifier et ouvrir Pli");
  expect((await vue.findByRole("alert")).textContent).toContain(
    "Connexion SMTP impossible",
  );
  expect(ouvrir).not.toHaveBeenCalled();
  expect(JSON.parse(String(appeler.mock.calls[1][1]?.body))).toEqual({
    nom: "Alice",
    adresse,
    secret: "reception",
    invitation: null,
    code: "",
    imap: { host: "imap.exemple.test", port: 993, tls: "implicit" },
    smtp: { host: "smtp.exemple.test", port: 2465, tls: "starttls" },
    envoi: { identifiant: "identifiant", secret: "envoi" },
  });
  const session = { account_id: 7, address: adresse, expires_at: 6000 };
  appeler.mockResolvedValueOnce(Response.json(session));
  await clic("Vérifier et ouvrir Pli");
  await waitFor(() => expect(ouvrir).toHaveBeenCalledWith(session));
});

it("l’invité garde son adresse, corrige IMAP et ne rejoue pas un lien fermé", async () => {
  const { appeler, ouvrir, vue, clic, saisir } = preparer({
    premiere: false,
    adresse,
    banc: true,
  });
  expect(await vue.findByText(adresse)).toBeTruthy();
  await clic("Commencer");
  await saisir("Pour commencer, quel est votre nom ?", "Alice");
  await clic("Suivant");
  await saisir("Mot de passe de la boîte", "fictif");
  await clic("Suivant");
  expect(await vue.findByRole("checkbox")).toHaveProperty("checked", true);
  appeler.mockResolvedValueOnce(
    Response.json({ code: "imap_refuse", message: "refus" }, { status: 422 }),
  );
  await clic("Vérifier et ouvrir Pli");
  expect((await vue.findByRole("alert")).textContent).toContain(
    "IMAP impossible",
  );
  expect(await vue.findByLabelText("Serveur IMAP")).toHaveProperty(
    "value",
    "127.0.0.1",
  );
  expect(JSON.parse(String(appeler.mock.calls[1][1]?.body))).toMatchObject({
    adresse,
    invitation: "jeton",
    envoi: null,
    imap: { port: 3993 },
    smtp: { port: 3465, tls: "implicit" },
  });
  await clic("Suivant");
  appeler.mockResolvedValueOnce(
    Response.json(
      { code: "installation_fermee", message: "fermé" },
      { status: 403 },
    ),
  );
  await clic("Vérifier et ouvrir Pli");
  expect((await vue.findByRole("link")).textContent).toContain("Se connecter");
  expect(vue.queryByRole("button")).toBeNull();
  expect(ouvrir).not.toHaveBeenCalled();
});

it("demande la preuve de démarrage à distance et ne l’inscrit pas dans l’URL", async () => {
  const { vue, clic, saisir, appeler } = preparer({
    ...etat,
    banc: true,
    code_requis: true,
  });
  await clic("Commencer");
  expect(await vue.findByText(/Copiez le code/)).toBeTruthy();
  await saisir("Code d’installation", "preuve");
  await clic("Suivant");
  expect(
    await vue.findByLabelText("Pour commencer, quel est votre nom ?"),
  ).toBeTruthy();
  expect(location.href).not.toContain("preuve");
  await saisir("Pour commencer, quel est votre nom ?", "Alice");
  await clic("Suivant");
  await saisir("Quelle est votre adresse mail ?", adresse);
  await clic("Suivant");
  await saisir("Mot de passe de la boîte", "fictif");
  await clic("Suivant");
  const envoyer = await vue.findByRole("button", {
    name: "Vérifier et ouvrir Pli",
  });
  const formulaire = envoyer.closest("form");
  if (!formulaire) throw new Error("Formulaire absent");
  const attente = reponseRetenue();
  appeler.mockReturnValueOnce(attente.promise);
  fireEvent.submit(formulaire);
  await waitFor(() => expect(envoyer).toHaveProperty("disabled", true));
  expect(vue.getByRole("status").textContent).toContain("Vérification");
  fireEvent.submit(formulaire);
  expect(appeler).toHaveBeenCalledTimes(2);
  attente.resolve(
    Response.json(
      { code: "code_invalide", message: "invalide" },
      { status: 403 },
    ),
  );
  expect((await vue.findByRole("alert")).textContent).toContain(
    "Vérifiez le code",
  );
  expect(await vue.findByLabelText("Code d’installation")).toHaveProperty(
    "value",
    "preuve",
  );
});

it("crée un lien en fragment et le retire à la révocation", async () => {
  const creation = reponseRetenue();
  const appeler = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([]))
    .mockReturnValueOnce(creation.promise)
    .mockResolvedValueOnce(Response.json([{ adresse, expiration: 6000 }]))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal("fetch", appeler);
  const vue = render(() => <Invitations />);
  fireEvent.click(vue.getByRole("button"));
  fireEvent.input(
    await vue.findByLabelText("Adresse de la personne à inviter"),
    { target: { value: adresse } },
  );
  const creer = vue.getByRole("button", { name: "Créer le lien" });
  await waitFor(() => expect(creer).toHaveProperty("disabled", false));
  const formulaire = creer.closest("form");
  if (!formulaire) throw new Error("Formulaire absent");
  fireEvent.click(creer);
  fireEvent.submit(formulaire);
  expect(appeler).toHaveBeenCalledTimes(2);
  creation.resolve(Response.json({ invitation: "invitation-fictive" }));
  expect(await vue.findByLabelText("Lien d’invitation")).toHaveProperty(
    "value",
    `${location.origin}/#invitation=invitation-fictive`,
  );
  const revoquer = await vue.findByRole("button", { name: /Révoquer/ });
  await waitFor(() => expect(revoquer).toHaveProperty("disabled", false));
  fireEvent.click(revoquer);
  await waitFor(() =>
    expect(vue.queryByLabelText("Lien d’invitation")).toBeNull(),
  );
  expect(appeler.mock.calls.map((c) => c[1]?.method)).toEqual([
    "GET",
    "POST",
    "GET",
    "DELETE",
    "GET",
  ]);
});

it("permet de révoquer une invitation plus ancienne sans créer de nouveau lien", async () => {
  const appeler = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ adresse, expiration: 6000 }]))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal("fetch", appeler);
  const vue = render(() => <Invitations />);
  const ouvrir = vue.getByRole("button");
  expect(ouvrir).toHaveProperty("disabled", false);
  fireEvent.click(ouvrir);
  const retirer = await vue.findByRole("button", { name: /Révoquer/ });
  await waitFor(() => expect(retirer).toHaveProperty("disabled", false));
  fireEvent.click(retirer);
  await waitFor(() => expect(vue.queryByText(adresse)).toBeNull());
  expect(vue.queryByRole("alert")).toBeNull();
  expect(appeler.mock.calls.map((c) => c[1]?.method)).toEqual([
    "GET",
    "DELETE",
    "GET",
  ]);
});

it("respecte le champ choisi pendant l’ouverture de la page IMAP", async () => {
  const { vue, clic, saisir } = preparer({
    premiere: false,
    adresse,
    banc: true,
  });
  await clic("Commencer");
  await saisir("Pour commencer, quel est votre nom ?", "Alice");
  const animations: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (action: FrameRequestCallback) =>
    animations.push(action),
  );
  await clic("Suivant");
  const port = await vue.findByLabelText("Port");
  port.focus();
  expect(animations.length).toBeGreaterThan(0);
  for (const action of animations.splice(0)) action(0);
  expect(document.activeElement).toBe(port);
  await clic("← Retour");
  await clic("← Retour");
  const debut = await vue.findByRole("button", { name: "Commencer" });
  debut.focus();
  for (const action of animations.splice(0)) action(0);
  expect(document.activeElement).toBe(debut);
});
