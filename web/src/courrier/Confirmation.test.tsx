import { render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { creerConfirmations } from "../sync/confirmations";
import { Confirmation } from "./Confirmation";

afterEach(() => vi.useRealTimers());

function ouvrir() {
  vi.useFakeTimers();
  const confirmations = creerConfirmations();
  const vue = render(() => <Confirmation confirmations={confirmations} />);
  function bulle() {
    flush();
    return vue.container.querySelector("[data-confirmation]")?.textContent;
  }
  return { commencer: confirmations.commencer, bulle, fermer: vue.unmount };
}

it.each([
  ["lu", "1 fil marqué comme lu", "2 fils marqués comme lus"],
  ["non_lu", "1 fil marqué comme non lu", "2 fils marqués comme non lus"],
  ["etoile", "1 fil ajouté aux favoris", "2 fils ajoutés aux favoris"],
  ["sans_etoile", "1 fil retiré des favoris", "2 fils retirés des favoris"],
  ["marquer_pile", "1 fil ajouté à De côté", "2 fils ajoutés à De côté"],
  ["retirer_pile", "1 fil retiré de De côté", "2 fils retirés de De côté"],
] as const)("confirme %s au singulier comme au pluriel", (type, un, deux) => {
  const { commencer, bulle } = ouvrir();
  const pile = type.endsWith("_pile") ? "de_cote" : undefined;
  commencer({ type, pile })(1);
  expect(bulle()).toBe(un);
  commencer({ type, pile })(2);
  expect(bulle()).toBe(deux);
});

it("distingue la lettre du fil, les piles et le dossier entier", () => {
  const { commencer, bulle } = ouvrir();
  commencer({ type: "corbeille", fil: "a" })(1);
  expect(bulle()).toBe("Message mis dans la Corbeille");
  commencer({ type: "vers_indesirables", fil: "b" })(1);
  expect(bulle()).toBe("Message placé dans les indésirables");
  commencer({ type: "vider_dossier" })(1);
  expect(bulle()).toBe("Dossier vidé");
  commencer({ type: "marquer_pile", pile: "repondre_plus_tard" })(3);
  expect(bulle()).toBe("3 fils ajoutés à Répondre plus tard");
});

it("ignore une réponse tardive, efface le succès précédent et ne confirme aucun refus", () => {
  const { commencer, bulle } = ouvrir();
  expect(bulle()).toBeUndefined();
  const avant = commencer({ type: "archiver" });
  commencer({ type: "corbeille" })(2);
  avant(1);
  expect(bulle()).toBe("2 fils mis dans la Corbeille");
  const suite = commencer({ type: "corbeille" });
  expect(bulle()).toBeUndefined();
  suite(0);
  expect(bulle()).toBeUndefined();
});

it("repart pour 3,5 secondes même à texte identique et libère la minuterie en quittant le courrier", () => {
  const { commencer, bulle, fermer } = ouvrir();
  const confirmer = () => commencer({ type: "corbeille" })(1);
  const texte = "1 fil mis dans la Corbeille";
  confirmer();
  expect(bulle()).toBe(texte);
  vi.advanceTimersByTime(2700);
  confirmer();
  expect(bulle()).toBe(texte);
  vi.advanceTimersByTime(3499);
  expect(bulle()).toBe(texte);
  vi.advanceTimersByTime(1);
  expect(bulle()).toBeUndefined();
  const avant = vi.getTimerCount();
  confirmer();
  expect(bulle()).toBe(texte);
  fermer();
  flush();
  expect(vi.getTimerCount()).toBe(avant);
});
