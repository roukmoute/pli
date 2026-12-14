import { expect, it, onTestFinished, vi } from "vitest";
import {
  envoyerOctets,
  getJson,
  onSessionExpired,
  PAUSES_RESEAU,
  reglerReprisesReseau,
  request,
} from "./api";

it("appelle l’API v1 et renvoie le résultat du décodeur", async () => {
  const body = { status: "ok" };
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json(body));
  vi.stubGlobal("fetch", fetchMock);
  const decode = vi.fn((_body: unknown) => "disponible");

  const result = await getJson("/health", decode);

  expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/v1/health", {
    method: "GET",
    body: undefined,
    credentials: "same-origin",
    redirect: "error",
    headers: { Accept: "application/json" },
  });
  expect(decode).toHaveBeenCalledExactlyOnceWith(body);
  expect(result).toBe("disponible");
});

it("transmet le statut, le code et le message d’une erreur API", async () => {
  const body = { code: "not_found", message: "Route inconnue." };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json(body, { status: 404 })),
  );

  await expect(getJson("/inconnue", vi.fn())).rejects.toMatchObject({
    status: 404,
    ...body,
  });
});

it("ignore le refus tardif d’une ancienne session et signale celui de la session courante", async () => {
  const expired = vi.fn();
  const unsubscribe = onSessionExpired(expired);
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  const denied = () => new Response(null, { status: 401 });
  try {
    let finish!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const previous = request("/courrier");
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await request("/session", "POST", {});
    finish(denied());
    await expect(previous).rejects.toMatchObject({ status: 401 });
    fetchMock.mockResolvedValueOnce(denied());
    await expect(request("/session", "POST", {})).rejects.toMatchObject({
      status: 401,
    });
    expect(expired).not.toHaveBeenCalled();
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const current = request("/courrier", "POST", {});
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await request("/session");
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await request("/brouillons", "POST", {});
    finish(denied());
    await expect(current).rejects.toMatchObject({
      status: 401,
    });
    expect(expired).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});

it.each([
  null,
  "indisponible",
  {},
  { code: 42, message: "Erreur" },
  { code: "erreur", message: 42 },
])(
  "fournit une erreur HTTP générique pour un corps invalide (%j)",
  async (body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(body, { status: 503 })),
    );

    await expect(getJson("/health", vi.fn())).rejects.toMatchObject({
      status: 503,
      code: "http_error",
      message: "Erreur HTTP 503.",
    });
  },
);

it("envoie des octets tels quels, sous leurs en-têtes, et rend le détail d’un refus", async () => {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  const octets = new Blob(["plan"]);
  const arret = new AbortController();
  fetchMock.mockResolvedValueOnce(Response.json({ recu: 4 }));
  const reponse = await envoyerOctets(
    "/drafts/a/attachments",
    octets,
    { "Content-Type": "application/pdf", "X-Pli-Position": "0" },
    arret.signal,
  );
  expect(await reponse.json()).toEqual({ recu: 4 });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    "/api/v1/drafts/a/attachments",
    {
      method: "POST",
      body: octets,
      credentials: "same-origin",
      redirect: "error",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/pdf",
        "X-Pli-Position": "0",
      },
      signal: arret.signal,
    },
  );
  const refus = {
    code: "piece_trop_grosse",
    message: "Trop gros.",
    taille_max: 1048576,
  };
  fetchMock.mockResolvedValueOnce(Response.json(refus, { status: 413 }));
  await expect(
    envoyerOctets("/drafts/a/attachments", octets, {}),
  ).rejects.toMatchObject({ status: 413, details: refus });
});

it("rejoue une lecture ou une ouverture de session coupée par le réseau, jamais une écriture", async () => {
  // Les autres tests modèlent une requête déjà échouée : ici, les vraies pauses.
  reglerReprisesReseau(PAUSES_RESEAU);
  onTestFinished(() => reglerReprisesReseau([]));
  vi.useFakeTimers();
  const coupure = () => Promise.reject(new TypeError("Failed to fetch"));
  const appels: string[] = [];
  let pannes = 2;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      appels.push(`${init.method} ${url}`);
      if (pannes-- > 0) return coupure();
      return Response.json({ ok: true });
    }),
  );
  // Deux coupures de suite : la troisième tentative aboutit.
  const lecture = request("/views/reception");
  await vi.advanceTimersByTimeAsync(199);
  expect(appels).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(appels).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(599);
  expect(appels).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(await (await lecture).json()).toEqual({ ok: true });
  expect(appels).toEqual(Array(3).fill("GET /api/v1/views/reception"));
  // Une troisième coupure de suite est rendue telle quelle.
  appels.length = 0;
  pannes = 3;
  const session = request("/session", "POST", { address: "a", password: "b" });
  const rejet = expect(session).rejects.toThrow("Failed to fetch");
  await vi.advanceTimersByTimeAsync(800);
  await rejet;
  expect(appels).toEqual(Array(3).fill("POST /api/v1/session"));
  // Une écriture, ou une lecture annulée, ne repart pas.
  for (const [chemin, methode] of [
    ["/drafts/b", "PUT"],
    ["/files", "POST"],
    ["/files/f", "DELETE"],
  ] as const) {
    appels.length = 0;
    pannes = 1;
    await expect(request(chemin, methode, {})).rejects.toThrow(
      "Failed to fetch",
    );
    expect(appels).toHaveLength(1);
  }
  appels.length = 0;
  pannes = 1;
  const arret = new AbortController();
  arret.abort();
  await expect(
    request("/folders", "GET", undefined, arret.signal),
  ).rejects.toThrow("Failed to fetch");
  expect(appels).toHaveLength(1);
  // Une autre erreur que la coupure n’est pas rejouée.
  appels.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      appels.push(url);
      throw new SyntaxError("Adresse invalide");
    }),
  );
  await expect(request("/folders")).rejects.toThrow("Adresse invalide");
  expect(appels).toHaveLength(1);
  vi.useRealTimers();
});
