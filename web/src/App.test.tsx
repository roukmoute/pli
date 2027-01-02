import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { fil, page } from "../tests/fils";
import { preferencesDeTest } from "../tests/preferences";
import receptionVide from "../tests/reception-vide.json";
import { reponseRetenue } from "../tests/reponse-retenue";
import App from "./App";
import { connexionFr } from "./i18n/fr";
import { getJson } from "./sync/api";
import * as appareil from "./sync/cache";
import { APPAREIL, choisirAppareil, effacerAppareil } from "./sync/cache";
import {
  confirmerBoite,
  effacerPosition,
  pagePrecedente,
  RETRAIT,
} from "./sync/onglet";

const address = "alice@recette.test";
const password = "secret-fictif";
const session = (expires = Math.floor(Date.now() / 1000) + 300) => ({
  address,
  account_id: 3,
  expires_at: expires,
});

function denied(code = "session_expiree", status = 401) {
  return Response.json({ code, message: "Échec" }, { status });
}

function mount(
  initial: Response | Promise<Response>,
  lireReception = () => Promise.resolve(Response.json(receptionVide)),
) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(Promise.resolve(initial));
  vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
    if (url === "/api/v1/workflows") return Promise.resolve(Response.json([]));
    if (url === "/api/v1/views/reception") return lireReception();
    if (url === "/api/v1/preferences")
      return Promise.resolve(Response.json(preferencesDeTest()));
    // Sans fournisseur d’identité, la page de connexion reste celle du secret.
    if (url === "/api/v1/federation") return Promise.resolve(Response.json({}));
    return fetchMock(url, init);
  });
  const view = render(() => <App />);
  const visites = () =>
    fetchMock.mock.calls.filter(([url]) => url === "/api/v1/session");
  return { view, fetchMock, visites };
}

afterEach(() => {
  document.documentElement.lang = "fr";
  vi.useRealTimers();
  // La page de compte, ouverte par un test, ne doit pas accueillir le suivant.
  history.replaceState(null, "", "/");
});

it("garde l’adresse, replace le focus et envoie une seule demande par soumission", async () => {
  const { view, fetchMock } = mount(denied());
  const submit = (await view.findByRole("button", {
    name: "Se connecter",
  })) as HTMLButtonElement;
  expect(view.queryByText(/Votre session a expiré/)).toBeNull();
  const email = view.getByLabelText(
    "Adresse de messagerie",
  ) as HTMLInputElement;
  const secret = view.getByLabelText(
    "Secret de messagerie",
  ) as HTMLInputElement;
  expect(email.autocomplete).toBe("username");
  expect(email.getAttribute("spellcheck")).toBe("false");
  expect(secret.autocomplete).toBe("current-password");
  fireEvent.input(email, { target: { value: address } });
  fireEvent.input(secret, { target: { value: password } });
  let respond!: (response: Response) => void;
  fetchMock.mockReturnValueOnce(
    new Promise((resolve) => {
      respond = resolve;
    }),
  );
  const form = submit.form as HTMLFormElement;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/api/v1/session",
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      body: JSON.stringify({ address, password, appareil_de_confiance: false }),
    }),
  );
  respond(denied("identifiants_invalides"));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Adresse ou secret de messagerie incorrect.",
  );
  expect(document.activeElement).toBe(secret);
  expect(email.value).toBe(address);
  expect(secret.value).toBe("");
  fireEvent.input(secret, { target: { value: password } });
  fetchMock.mockResolvedValueOnce(denied("service_indisponible", 503));
  fireEvent.submit(form);
  await view.findByText(/service de messagerie est indisponible/);
  expect(document.activeElement).toBe(submit);
  expect(email.value).toBe(address);
  fireEvent.click(view.getByLabelText("Appareil de confiance"));
  fetchMock.mockResolvedValueOnce(Response.json(session()));
  fireEvent.submit(form);
  await view.findByRole("heading", { name: "Réception" });
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/v1/session",
    expect.objectContaining({
      body: JSON.stringify({ address, password, appareil_de_confiance: true }),
    }),
  );
  expect(view.queryByRole("alert")).toBeNull();
  view.getByText(address);
  fireEvent.click(
    view
      .getByText(address, { selector: "header a > span" })
      .closest("a") as HTMLElement,
  );
  // La page de compte lit d’abord ses boîtes ; la déconnexion vient ensuite.
  const sortie = await view.findByRole("button", { name: "Se déconnecter" });
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  fireEvent.click(sortie);
  await view.findByRole("heading", { name: "Connexion" });
  expect(view.queryByText(/Votre session a expiré/)).toBeNull();
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/api/v1/session",
    expect.objectContaining({ method: "DELETE" }),
  );
});

it.each([
  { confiance: false, langue: null, apparence: null },
  { confiance: true, langue: "en", apparence: '{"densite":"compacte"}' },
])(
  "à la déconnexion, seul un appareil de confiance garde langue et apparence ($confiance)",
  async ({ confiance, langue, apparence }) => {
    localStorage.clear();
    const espion = vi
      .spyOn(appareil, "appareilDeConfiance")
      .mockReturnValue(confiance);
    try {
      const { view, fetchMock } = mount(Response.json(session()));
      await view.findByRole("heading", { name: "Réception" });
      // La boîte a donné sa langue à l’appareil ; l’appareil a choisi son apparence.
      await waitFor(() =>
        expect(localStorage.getItem("pli.langue")).not.toBeNull(),
      );
      localStorage.setItem("pli.langue", "en");
      localStorage.setItem(
        "pli.preferences.appareil",
        '{"densite":"compacte"}',
      );
      fireEvent.click(
        view
          .getByText(address, { selector: "header a > span" })
          .closest("a") as HTMLElement,
      );
      const sortie = await view.findByRole("button", {
        name: "Se déconnecter",
      });
      sessionStorage.setItem("pli.relances", "[100000]");
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
      fireEvent.click(sortie);
      await view.findByRole("heading", { name: "Connexion" });
      expect(sessionStorage.getItem("pli.relances")).toBeNull();
      expect(localStorage.getItem("pli.langue")).toBe(langue);
      expect(localStorage.getItem("pli.preferences.appareil")).toBe(apparence);
    } finally {
      espion.mockRestore();
      sessionStorage.removeItem("pli.relances");
      localStorage.clear();
    }
  },
);

function appareilDeTest() {
  const s = session();
  const contexte = `7.3.2.${s.expires_at}`;
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const navigation = vi
    .spyOn(performance, "getEntriesByType")
    .mockReturnValue([
      { serverTiming: [{ name: "pli", description: contexte }] },
    ] as unknown as PerformanceEntry[]);
  return { s, contexte, navigation };
}

it("attend le serveur avant de reproposer une visite en cache et oublie le choix passé", async () => {
  const { s, contexte, navigation } = appareilDeTest();
  try {
    await choisirAppareil({ ...s, contexte, bienvenue: "visite" }, true);
    const auth = reponseRetenue();
    const { view, visites } = mount(auth.promise);
    await waitFor(() => expect(visites()).toHaveLength(1));
    expect(view.queryByText("Passer la visite")).toBeNull();
    auth.resolve(Response.json(s, { headers: { "x-pli-cache": contexte } }));
    await view.findByRole("heading", { name: "Réception" });
    const copie = JSON.parse(localStorage.getItem(APPAREIL) ?? "{}");
    expect(copie.account_id).toBe(s.account_id);
    expect(copie.bienvenue).toBeUndefined();
    expect(view.queryByText("Passer la visite")).toBeNull();
  } finally {
    navigation.mockRestore();
    await effacerAppareil();
  }
});

it("ouvre le cache de la Réception dès le prochain démarrage après la visite", async () => {
  const { s, contexte, navigation } = appareilDeTest();
  try {
    await choisirAppareil({ ...s, contexte, bienvenue: "visite" }, true);
    const { view, fetchMock } = mount(
      Response.json(
        {
          ...s,
          bienvenue: [{ sujet: "bienvenue", recu: null, lecture: null }],
        },
        { headers: { "x-pli-cache": contexte } },
      ),
    );
    const passer = await view.findByRole("button", {
      name: "Passer la visite",
    });
    fetchMock.mockResolvedValueOnce(Response.json([]));
    fireEvent.click(passer);
    await view.findByRole("heading", { name: "Réception" });
    view.unmount();
    const auth = reponseRetenue();
    const retour = mount(auth.promise);
    await retour.view.findByRole("heading", { name: "Réception" });
    expect(retour.view.queryByText("Passer la visite")).toBeNull();
    auth.resolve(Response.json(s, { headers: { "x-pli-cache": contexte } }));
  } finally {
    navigation.mockRestore();
    await effacerAppareil();
  }
});

it("affiche la copie autorisée avant la session et retire le compte au changement de contexte", async () => {
  const { s, contexte, navigation } = appareilDeTest();
  const disque = await choisirAppareil({ ...s, contexte }, true);
  const lettre = fil("mémorisée", 100);
  disque?.ecrire("vue", "reception", page([lettre], null, 13));
  const liste = reponseRetenue();
  const auth = reponseRetenue();
  const { view, fetchMock } = mount(auth.promise, () => liste.promise);
  await view.findByText(lettre.objet);
  const copie = disque?.prendre("vue", "reception");
  if (!copie) throw Error("La réception de test doit être mémorisée.");
  expect(
    view.getByText(
      `Copie locale du ${new Date(copie.date).toLocaleString("fr")}`,
    ),
  ).toBeTruthy();
  view.getByText(address);
  liste.resolve(Response.json(receptionVide));
  auth.resolve(Response.json(s, { headers: { "x-pli-cache": contexte } }));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  const autre = { ...s, address: "partage@recette.test", account_id: 8 };
  fetchMock.mockResolvedValueOnce(
    Response.json(autre, {
      headers: { "x-pli-cache": `9.8.0.${s.expires_at}` },
    }),
  );
  window.dispatchEvent(new Event("online"));
  await view.findByText(autre.address);
  expect(view.queryByText(address)).toBeNull();
  expect(localStorage.getItem(APPAREIL)).toBeNull();
  fetchMock.mockResolvedValueOnce(denied());
  window.dispatchEvent(new StorageEvent("storage", { key: APPAREIL }));
  await view.findByRole("heading", { name: "Connexion" });
  view.unmount();
  navigation.mockRestore();
  await effacerAppareil();
});

it("masque les anciennes lignes pendant la vérification d’une nouvelle révision du tri", async () => {
  const s = session();
  const confirmer = (n: number) =>
    Response.json(s, {
      headers: { "x-pli-cache": `7.3.${n}.${s.expires_at}` },
    });
  const { view, fetchMock } = mount(confirmer(2));
  await view.findByText(address);
  const attente = reponseRetenue<appareil.CacheDisque | undefined>();
  const controle = vi
    .spyOn(appareil, "confirmerAppareil")
    .mockReturnValueOnce(attente.promise);
  try {
    const appels = fetchMock.mock.calls.length;
    window.dispatchEvent(new StorageEvent("storage", { key: "affichage" }));
    expect(fetchMock).toHaveBeenCalledTimes(appels);
    fetchMock.mockResolvedValueOnce(confirmer(3));
    window.dispatchEvent(new Event("focus"));
    await view.findByText("Ouverture de Pli…");
    expect(view.queryByText(address)).toBeNull();
    attente.resolve(undefined);
    await view.findByText(address);
  } finally {
    controle.mockRestore();
  }
});

it("abandonne l’ouverture si la vue se ferme pendant la lecture du disque", async () => {
  const attente =
    reponseRetenue<Awaited<ReturnType<typeof appareil.reprendreAppareil>>>();
  const lecture = vi
    .spyOn(appareil, "reprendreAppareil")
    .mockReturnValueOnce(attente.promise);
  try {
    const { view, fetchMock } = mount(Response.json(session()));
    await waitFor(() => expect(lecture).toHaveBeenCalledOnce());
    view.unmount();
    attente.resolve(undefined);
    await attente.promise;
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    lecture.mockRestore();
  }
});

it("change la langue avant la connexion et traduit les erreurs", async () => {
  const { view, fetchMock } = mount(denied());
  await view.findByLabelText("Adresse de messagerie");
  fireEvent.change(view.getByLabelText("Langue"), { target: { value: "en" } });
  const email = await view.findByLabelText("Email address");
  expect(document.documentElement.lang).toBe("en");
  fireEvent.input(email, { target: { value: address } });
  fireEvent.input(view.getByLabelText("Email password"), {
    target: { value: password },
  });
  fetchMock.mockResolvedValueOnce(denied("identifiants_invalides"));
  fireEvent.click(view.getByRole("button", { name: "Sign in" }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Incorrect email address or password.",
  );
  fireEvent.change(view.getByLabelText("Language"), {
    target: { value: "fr" },
  });
  await view.findByText("Adresse ou secret de messagerie incorrect.");
  expect(document.documentElement.lang).toBe("fr");
});

it("restaure une session puis quitte la Réception au premier refus d’une route de données", async () => {
  const { view, fetchMock } = mount(Response.json(session()));
  await view.findByText(address);
  fetchMock.mockResolvedValueOnce(denied());
  await expect(getJson("/courrier", () => null)).rejects.toMatchObject({
    status: 401,
  });
  await view.findByRole("heading", { name: "Connexion" });
  view.getByText("Votre session a expiré. Reconnectez-vous.");
  expect(view.queryByText(address)).toBeNull();
});

it("revérifie la session lorsque l’on revient dans un onglet après une déconnexion", async () => {
  const { view, fetchMock } = mount(Response.json(session()));
  await view.findByText(address);
  fetchMock.mockResolvedValueOnce(denied());
  window.dispatchEvent(new Event("focus"));
  await view.findByRole("heading", { name: "Connexion" });
  expect(view.queryByText(address)).toBeNull();
});

it("garde la vue du même compte et écarte une ancienne vérification de session en échec", async () => {
  const { view, fetchMock } = mount(Response.json(session()));
  const boite = await view.findByRole("heading", { name: "Réception" });
  let rejeter!: (raison: Error) => void;
  fetchMock.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejeter = reject;
      }),
  );
  window.dispatchEvent(new Event("focus"));
  const adresse = "autre-alias@recette.test";
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...session(), address: adresse }),
  );
  window.dispatchEvent(new Event("pageshow"));
  await view.findByText(adresse);
  rejeter(new TypeError("Ancienne connexion interrompue"));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(view.getByRole("heading", { name: "Réception" })).toBe(boite);
  view.getByText(adresse);
  expect(view.queryByRole("alert")).toBeNull();
});

it("verrouille une réception ouverte à l’échéance annoncée par le serveur", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
  const { view } = mount(Response.json(session(Date.now() / 1000 + 3)));
  await vi.advanceTimersByTimeAsync(10);
  expect(view.getByRole("heading", { name: "Réception" })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(2989);
  view.getByText(address);
  await vi.advanceTimersByTimeAsync(1);
  view.getByRole("heading", { name: "Connexion" });
  view.getByText("Votre session a expiré. Reconnectez-vous.");
});

it("permet de réessayer après une lecture ou une fermeture indisponible", async () => {
  let finish!: (response: Response) => void;
  const { view, fetchMock } = mount(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await view.findByText("Ouverture de Pli…");
  expect(view.queryByRole("button", { name: "Réessayer" })).toBeNull();
  finish(denied("service_indisponible", 503));
  const retry = await view.findByRole("button", { name: "Réessayer" });
  fetchMock.mockResolvedValueOnce(Response.json(session()));
  fireEvent.click(retry);
  fireEvent.click(
    (await view.findByText(address, { selector: "header a > span" })).closest(
      "a",
    ) as HTMLElement,
  );
  const close = (await view.findByRole("button", {
    name: "Se déconnecter",
  })) as HTMLButtonElement;
  let fail!: (reason: Error) => void;
  fetchMock.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  fireEvent.click(close);
  fireEvent.click(close);
  // Deux lectures de session, le bandeau, la page des boîtes et une seule fermeture.
  expect(fetchMock).toHaveBeenCalledTimes(5);
  fail(new TypeError("Connexion interrompue"));
  await waitFor(() => expect(close.disabled).toBe(false));
  // La page de compte annonce l’échec de la fermeture, et reste ouverte.
  expect(
    view
      .getAllByRole("alert")
      .some((a) => a.textContent === connexionFr.offline),
  ).toBe(true);
  view.getByRole("heading", { name: "Comptes et réglages" });
});

it("restaure encore la session une milliseconde avant son échéance", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-01-01T12:00:00.999Z"));
  const { view } = mount(Response.json(session((Date.now() + 1) / 1000)));
  await vi.advanceTimersByTimeAsync(0);
  view.getByRole("heading", { name: "Réception" });
  await vi.advanceTimersByTimeAsync(1);
  view.getByRole("heading", { name: "Connexion" });
});

it("revient dans la boîte autorisée quand un autre onglet retire celle ouverte", async () => {
  confirmerBoite(2);
  history.replaceState(null, "", "/fil/ancien?boite=2");
  sessionStorage.setItem(
    "pli.position.2",
    JSON.stringify({ chemin: "/fil/ancien" }),
  );
  const lectures: (string | null)[] = [];
  const sessionInitiale = {
    ...session(),
    account_id: 2,
    address: "bob@recette.test",
  };
  let retiree = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (url === "/api/v1/session") {
        const scope = new Headers(init?.headers).get("X-Pli-Compte");
        lectures.push(scope);
        if (scope === "2")
          return retiree
            ? denied("compte_incorrect", 403)
            : Response.json(sessionInitiale);
        return Response.json(session());
      }
      if (url === "/api/v1/views/reception")
        return Response.json(receptionVide);
      if (url === "/api/v1/folders") return Response.json({ folders: [] });
      return Response.json([]);
    }),
  );
  const vue = render(() => <App />);
  try {
    await vue.findByText("bob@recette.test", { selector: "header a > span" });
    window.dispatchEvent(
      new StorageEvent("storage", { key: RETRAIT, newValue: "9" }),
    );
    expect(lectures).toEqual(["2"]);
    window.dispatchEvent(
      new StorageEvent("storage", { key: "préférence", newValue: "2" }),
    );
    expect(lectures).toEqual(["2"]);
    retiree = true;
    window.dispatchEvent(
      new StorageEvent("storage", { key: RETRAIT, newValue: "2" }),
    );
    await vue.findByText(address, { selector: "header a > span" });
    expect(lectures).toEqual(["2", "2", null]);
    expect(pagePrecedente(2)).toEqual({ chemin: "/reception" });
    expect(location.pathname).toBe("/reception");
    expect(location.search).toBe("");
  } finally {
    vue.unmount();
    effacerPosition();
    confirmerBoite();
    history.replaceState(null, "", "/");
  }
});

it("ignore les notifications d’une autre page avant la connexion et conserve un lien direct pendant une panne", async () => {
  confirmerBoite();
  history.replaceState(null, "", "/brouillons?boite=7");
  const attente = reponseRetenue();
  const { view, fetchMock } = mount(attente.promise);
  try {
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(
      new Headers(fetchMock.mock.calls[0][1]?.headers).get("X-Pli-Compte"),
    ).toBe("7");
    window.dispatchEvent(
      new StorageEvent("storage", { key: RETRAIT, newValue: "7" }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: APPAREIL, newValue: "préférence" }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    attente.resolve(denied("service_indisponible", 503));
    await view.findByRole("button", { name: "Réessayer" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(location.pathname + location.search).toBe("/brouillons?boite=7");
    confirmerBoite();
    history.replaceState(null, "", "/reception");
    fetchMock.mockResolvedValueOnce(denied("compte_incorrect", 403));
    fireEvent.click(view.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    confirmerBoite();
    history.replaceState(null, "", "/");
  }
});

it.each([
  [true, "1"],
  [false, "0"],
])(
  "au retour du fournisseur d’identité, garde le choix d’appareil de confiance (%s)",
  async (confiance, note) => {
    sessionStorage.setItem("pli.federation.confiance", note);
    const choix = vi
      .spyOn(appareil, "choisirAppareil")
      .mockResolvedValue(undefined);
    const controle = vi.spyOn(appareil, "confirmerAppareil");
    try {
      const { view, fetchMock } = mount(Response.json(session()));
      await view.findByRole("heading", { name: "Réception" });
      expect(choix).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ address }),
        confiance,
      );
      expect(controle).not.toHaveBeenCalled();
      expect(sessionStorage.getItem("pli.federation.confiance")).toBeNull();
      // La lecture suivante de la session revient au contrôle ordinaire.
      fetchMock.mockResolvedValueOnce(Response.json(session()));
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => expect(controle).toHaveBeenCalledOnce());
      expect(choix).toHaveBeenCalledOnce();
    } finally {
      choix.mockRestore();
      controle.mockRestore();
      sessionStorage.clear();
    }
  },
);

it("affiche la boîte dont la messagerie refuse le secret enregistré", async () => {
  const { view } = mount(
    Response.json({
      ...session(),
      plusieurs_boites: true,
      a_reconnecter: [{ id: 4, adresse: "bob@recette.test" }],
    }),
  );
  const formulaire = await view.findByRole("form", {
    name: "La messagerie refuse le secret enregistré de bob@recette.test",
  });
  expect(formulaire.querySelector("input")?.type).toBe("password");
});

it("ouvre le premier assistant uniquement à la demande du serveur", async () => {
  const { view, fetchMock } = mount(denied("installation_requise"));
  fetchMock.mockResolvedValueOnce(
    Response.json({
      premiere: true,
      banc: false,
      code_requis: false,
      adresse: null,
    }),
  );
  expect(await view.findByRole("button", { name: "Commencer" })).toBeTruthy();
  expect(fetchMock.mock.calls[1][0]).toBe("/api/v1/installation/etat");
  expect(view.queryByRole("button", { name: "Se connecter" })).toBeNull();
});

it("retire le lien privé avant d’ouvrir l’assistant sans charger le courrier local", async () => {
  const choix = vi.spyOn(appareil, "choisirAppareil");
  history.replaceState(null, "", "/#invitation=fictive");
  const { view, fetchMock } = mount(
    Response.json({
      premiere: false,
      adresse: address,
      banc: true,
      code_requis: false,
    }),
  );
  expect(await view.findByText(address)).toBeTruthy();
  expect(location.hash).toBe("");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/installation/etat");
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    invitation: "fictive",
  });
  try {
    const cliquer = async (name: string) =>
      fireEvent.click(await view.findByRole("button", { name }));
    await cliquer("Commencer");
    fireEvent.input(
      await view.findByLabelText("Pour commencer, quel est votre nom ?"),
      { target: { value: "Alice" } },
    );
    await cliquer("Suivant");
    fireEvent.input(await view.findByLabelText("Mot de passe de la boîte"), {
      target: { value: password },
    });
    await cliquer("Suivant");
    fetchMock.mockResolvedValueOnce(Response.json(session()));
    await cliquer("Vérifier et ouvrir Pli");
    await view.findByRole("heading", { name: "Réception", level: 1 });
    expect(choix).toHaveBeenCalledWith(
      expect.objectContaining({ address }),
      false,
    );
    expect(location.pathname).toBe("/reception");
  } finally {
    choix.mockRestore();
  }
});

function horlogeDeSession() {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
  return Date.now() / 1000;
}

it("une frappe prolonge la session sans recharger le courrier et sans signal à chaque caractère", async () => {
  const depart = horlogeDeSession();
  const reponse = (fin: number) =>
    Response.json(session(fin), { headers: { "x-pli-cache": `7.3.2.${fin}` } });
  const { view, fetchMock, visites } = mount(reponse(depart + 900));
  await vi.advanceTimersByTimeAsync(0);
  const reception = view.getByRole("heading", { name: "Réception" });
  expect(new Headers(visites()[0][1]?.headers).get("X-Pli-Activite")).toBe("1");
  await vi.advanceTimersByTimeAsync(299999);
  window.dispatchEvent(new Event("pointerdown"));
  expect(visites()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  const retenue = reponseRetenue();
  fetchMock.mockReturnValueOnce(retenue.promise);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
  expect(visites()).toHaveLength(2);
  expect(new Headers(visites()[1][1]?.headers).get("X-Pli-Activite")).toBe("1");
  await vi.advanceTimersByTimeAsync(11000);
  window.dispatchEvent(new Event("input"));
  expect(visites()).toHaveLength(2);
  retenue.resolve(reponse(depart + 1200));
  await vi.advanceTimersByTimeAsync(0);
  window.dispatchEvent(new Event("wheel"));
  expect(visites()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(589001);
  expect(view.getByRole("heading", { name: "Réception" })).toBe(reception);
  expect(visites()).toHaveLength(2);
  view.unmount();
  window.dispatchEvent(new Event("wheel"));
  window.dispatchEvent(new Event("focus"));
  expect(visites()).toHaveLength(2);
});

it("une échéance prolongée dans un autre onglet est confirmée sans renouvellement automatique", async () => {
  const depart = horlogeDeSession();
  const { view, fetchMock, visites } = mount(
    Response.json(session(depart + 3)),
  );
  await vi.advanceTimersByTimeAsync(0);
  fetchMock.mockResolvedValueOnce(Response.json(session(depart + 12)));
  await vi.advanceTimersByTimeAsync(3000);
  view.getByRole("heading", { name: "Réception" });
  expect(visites()).toHaveLength(2);
  expect(new Headers(visites()[1][1]?.headers).has("X-Pli-Activite")).toBe(
    false,
  );
  fetchMock.mockResolvedValueOnce(denied());
  await vi.advanceTimersByTimeAsync(9000);
  view.getByText("Votre session a expiré. Reconnectez-vous.");
  expect(visites()).toHaveLength(3);
  expect(new Headers(visites()[2][1]?.headers).has("X-Pli-Activite")).toBe(
    false,
  );
});

it("ne prolonge ni un onglet masqué, ni une synchronisation, mais réagit au retour", async () => {
  const depart = horlogeDeSession();
  const masque = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    const reponse = () => Response.json(session(depart + 60));
    const { view, fetchMock } = mount(reponse());
    await vi.advanceTimersByTimeAsync(20000);
    const visites = () =>
      fetchMock.mock.calls
        .filter(([url]) => url === "/api/v1/session")
        .map(([, init]) => new Headers(init?.headers).get("X-Pli-Activite"));
    expect(visites()).toEqual([null]);
    window.dispatchEvent(new Event("input"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(visites()).toEqual([null]);
    fetchMock.mockResolvedValueOnce(reponse());
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(visites()).toEqual([null, null]);
    masque.mockReturnValue(false);
    fetchMock.mockResolvedValueOnce(Response.json(session(depart + 80)));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(visites()).toEqual([null, null, "1"]);
    await vi.advanceTimersByTimeAsync(20000);
    fetchMock.mockResolvedValueOnce(Response.json(session(depart + 100)));
    window.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(0);
    expect(visites()).toEqual([null, null, "1", "1"]);
    view.unmount();
  } finally {
    masque.mockRestore();
  }
});

it("écarte une réponse déjà périmée sans relire la session en boucle", async () => {
  const depart = horlogeDeSession();
  const { view, fetchMock } = mount(Response.json(session(depart)));
  await vi.advanceTimersByTimeAsync(1000);
  view.getByRole("heading", { name: "Connexion" });
  view.getByText("Votre session a expiré. Reconnectez-vous.");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("attend les trente jours entiers sans entretenir un onglet oublié", async () => {
  const depart = horlogeDeSession();
  const mois = 30 * 86400;
  const { view, fetchMock, visites } = mount(
    Response.json(session(depart + mois)),
  );
  await vi.advanceTimersByTimeAsync(mois * 1000 - 1);
  view.getByRole("heading", { name: "Réception" });
  expect(visites()).toHaveLength(1);
  fetchMock.mockResolvedValueOnce(denied());
  await vi.advanceTimersByTimeAsync(1);
  view.getByText("Votre session a expiré. Reconnectez-vous.");
  expect(visites()).toHaveLength(2);
});

it("limite les tentatives après une coupure et reprend au geste suivant", async () => {
  const depart = horlogeDeSession();
  const { view, fetchMock, visites } = mount(
    Response.json(session(depart + 86400)),
  );
  await vi.advanceTimersByTimeAsync(300000);
  fetchMock.mockRejectedValueOnce(new TypeError("Hors ligne"));
  window.dispatchEvent(new Event("wheel"));
  await vi.advanceTimersByTimeAsync(9999);
  window.dispatchEvent(new Event("input"));
  expect(visites()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  fetchMock.mockResolvedValueOnce(Response.json(session(depart + 86710)));
  window.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(0);
  expect(visites()).toHaveLength(3);
  view.getByRole("heading", { name: "Réception" });
});

it("détecte le défilement sans bloquer le navigateur et libère l’écouteur à la fermeture", async () => {
  const ajout = vi.spyOn(window, "addEventListener");
  const retrait = vi.spyOn(window, "removeEventListener");
  try {
    const { view } = mount(Response.json(session()));
    await view.findByRole("heading", { name: "Réception" });
    expect(ajout).toHaveBeenCalledWith("wheel", expect.any(Function), {
      capture: true,
      passive: true,
    });
    const roue = ajout.mock.calls.find(([nom]) => nom === "wheel")?.[1];
    view.unmount();
    expect(retrait).toHaveBeenCalledWith("wheel", roue, true);
  } finally {
    ajout.mockRestore();
    retrait.mockRestore();
  }
});
