import { expect, it, vi } from "vitest";
import { chargerImages } from "./images-distantes";

function reponse(type = "image/png", taille = 1) {
  const blob = new Blob([new Uint8Array([9])], { type });
  Object.defineProperty(blob, "size", { value: taille });
  return { blob: async () => blob } as Response;
}

it("transmet uniquement le numéro de chaque image autorisée au relais de la boîte", async () => {
  const requete = vi
    .fn()
    .mockResolvedValueOnce(reponse())
    .mockRejectedValueOnce(Error("indisponible"))
    .mockResolvedValueOnce(reponse("image/svg+xml"));
  const { signal } = new AbortController();
  const images = await chargerImages(
    "id/2",
    new Set([0, 2, 7]),
    signal,
    requete,
  );
  expect(images).toEqual(new Map([[0, "data:image/png;base64,CQ=="]]));
  expect(requete.mock.calls).toEqual(
    [0, 2, 7].map((n) => [
      `/messages/id%2F2/remote-images/${n}`,
      "POST",
      null,
      signal,
    ]),
  );
});

it("borne le nombre d’images et la taille d’un chargement et honore son annulation", async () => {
  const source = new AbortController();
  const numeros = new Set(Array.from({ length: 105 }, (_, i) => i));
  const requete = vi.fn().mockResolvedValue(reponse());
  expect(
    (await chargerImages("id", numeros, source.signal, requete)).size,
  ).toBe(100);
  requete.mockClear().mockResolvedValue(reponse("image/png", 2 * 1024 * 1024));
  const images = await chargerImages("id", numeros, source.signal, requete);
  expect(images.size).toBe(10);
  expect(requete).toHaveBeenCalledTimes(10);
  requete.mockClear().mockResolvedValueOnce(reponse("image/png", 1));
  const depassement = await chargerImages(
    "id",
    numeros,
    source.signal,
    requete,
  );
  expect(depassement.size).toBe(10);
  expect(requete).toHaveBeenCalledTimes(11);
  source.abort();
  expect(
    (await chargerImages("id", numeros, source.signal, requete)).size,
  ).toBe(0);
});

it("ne démarre que quatre téléchargements en parallèle", async () => {
  const source = new AbortController();
  const requete = vi.fn().mockImplementation(async () => {
    await Promise.resolve();
    source.abort();
    return reponse();
  });
  await chargerImages(
    "id",
    new Set([0, 1, 2, 3, 4, 5]),
    source.signal,
    requete,
  );
  expect(requete).toHaveBeenCalledTimes(4);
});
