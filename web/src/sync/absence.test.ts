import { afterEach, expect, it, vi } from "vitest";
import { absence, redirection } from "./absence";
import { ApiError } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

function serveur(reponse: () => Response) {
  const appels: [string, string | undefined, unknown][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      appels.push([url, init.method, init.body]);
      return reponse();
    }),
  );
  return appels;
}

it("lit, active et arrête la réponse d’absence", async () => {
  const etat = {
    acces: true,
    relu: true,
    reponse: {
      active: true,
      nouveaux: false,
      message: "Absent.",
      debut: 10,
      fin: null,
    },
  };
  const appels = serveur(() => Response.json(etat));
  expect(await absence.lire(2)).toEqual({ etat, refus: null });
  expect(await absence.repondre(etat.reponse, 2)).toEqual({
    etat,
    refus: null,
  });
  await absence.arreter(2);
  expect(appels).toEqual([
    ["/api/v1/auto-reply", "GET", undefined],
    ["/api/v1/auto-reply", "PUT", JSON.stringify(etat.reponse)],
    ["/api/v1/auto-reply", "DELETE", undefined],
  ]);
});

it("lit, règle et arrête la redirection", async () => {
  const etat = {
    acces: true,
    relu: true,
    redirection: { adresses: ["bob@exemple.test"], garder_copie: false },
  };
  const appels = serveur(() => Response.json(etat));
  expect(await redirection.lire()).toEqual({ etat, refus: null });
  await redirection.rediriger(["bob@exemple.test"], false);
  await redirection.arreter();
  expect(appels).toEqual([
    ["/api/v1/forwarding", "GET", undefined],
    [
      "/api/v1/forwarding",
      "PUT",
      JSON.stringify({ adresses: ["bob@exemple.test"], garder_copie: false }),
    ],
    ["/api/v1/forwarding", "DELETE", undefined],
  ]);
});

it("rend l’état relu avec le refus de l’hébergeur, sans le code ni le message", async () => {
  serveur(() =>
    Response.json(
      {
        code: "droit_manquant",
        message: "Droit manquant.",
        acces: true,
        relu: true,
        redirection: null,
        reponse: { nom: "Ailleurs" },
      },
      { status: 403 },
    ),
  );
  expect(await redirection.rediriger(["bob@exemple.test"], true)).toEqual({
    etat: { acces: true, relu: true, redirection: null },
    refus: { code: "droit_manquant", message: "Droit manquant." },
  });
});

it("laisse passer un refus qui ne porte pas l’état de sa fonction", async () => {
  for (const corps of [
    { code: "requete_invalide", message: "Invalide." },
    { code: "x", message: "x", acces: "oui", relu: true, reponse: null },
    { code: "x", message: "x", acces: true, relu: 1, reponse: null },
    { code: "x", message: "x", acces: true, relu: true },
    { code: "x", message: "x", acces: true, reponse: null },
    { code: "x", message: "x", relu: true, reponse: null },
  ]) {
    serveur(() => Response.json(corps, { status: 422 }));
    await expect(
      absence.repondre(
        { active: true, nouveaux: false, message: " ", debut: null, fin: null },
        2,
      ),
    ).rejects.toBeInstanceOf(ApiError);
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("réseau coupé");
    }),
  );
  await expect(absence.lire(2)).rejects.toThrow("réseau coupé");
});
