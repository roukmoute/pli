import { flush } from "solid-js";
import { expect, it, onTestFinished } from "vitest";
import { type CleLibelle, choisirLangue, en, fr, langue, t } from "./index";

it("utilise le français par défaut et accepte un catalogue de même forme", () => {
  expect(t("inbox")).toBe("Réception");
  expect(t("moveToJunk")).toBe("Déplacer vers Indésirables");
  expect(t("inbox", { ...fr, inbox: "Inbox" })).toBe("Inbox");
});

it("refuse une clé absente à la compilation et à l’exécution", () => {
  // @ts-expect-error Une faute de clé doit également casser le contrôle TypeScript.
  expect(() => t("nouveauxMessagesInconnu")).toThrow("nouveauxMessagesInconnu");
  // @ts-expect-error Les propriétés héritées ne sont pas des libellés.
  expect(() => t("toString")).toThrow("toString");
});

// Ces mots s’écrivent de même en anglais : ils restent identiques sans rester français.
const IDENTIQUES = new Set<CleLibelle>([
  "menu",
  "clips",
  "workflow",
  "workflows",
  "workflowMore",
  "sortDate",
  "scheduleDate",
  "autoReplyDate",
  "kdriveTitle",
  "kdriveRoot",
  "familyImage",
  "familyPdf",
  "familyDocument",
  "familyArchive",
  "familyAudio",
  "cc",
  "secondsShort",
  "participants",
  "recipientSuggestions",
  "signature",
  "rulesConditions",
  "rulesActions",
  "rulesAction",
  "messageWord",
  "messagesWord",
  "searchMessages",
  "colorTurquoise",
  // Chaque langue garde son nom dans sa propre langue.
  "prefLanguageFr",
  "prefLanguageEn",
]);

it("traduit chaque libellé en anglais, sans en laisser un en français", () => {
  const restes = (Object.keys(fr) as CleLibelle[]).filter(
    (cle) => !en[cle]?.trim() || (en[cle] === fr[cle] && !IDENTIQUES.has(cle)),
  );
  expect(restes).toEqual([]);
  // Chaque exception est bien identique dans les deux langues.
  for (const cle of IDENTIQUES) expect(en[cle], cle).toBe(fr[cle]);
  expect(Object.keys(en).sort()).toEqual(Object.keys(fr).sort());
});

it("suit la langue choisie et la déclare à la page", () => {
  onTestFinished(() => {
    choisirLangue("fr");
    flush();
  });
  choisirLangue("en");
  flush();
  expect(langue()).toBe("en");
  expect(t("inbox")).toBe("Inbox");
  expect(t("trashThread")).toBe("Delete the thread");
  expect(document.documentElement.lang).toBe("en");
  choisirLangue("fr");
  flush();
  expect(t("inbox")).toBe("Réception");
  expect(document.documentElement.lang).toBe("fr");
});
