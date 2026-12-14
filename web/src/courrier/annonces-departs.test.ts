import { expect, it } from "vitest";
import { annonceDepart } from "./annonces-departs";

it.each([
  ["archiver", "1 fil archivé", "3 fils archivés"],
  ["corbeille", "1 fil mis dans la Corbeille", "3 fils mis dans la Corbeille"],
  ["restaurer", "1 fil restauré", "3 fils restaurés"],
  [
    "supprimer_definitivement",
    "1 fil supprimé définitivement",
    "3 fils supprimés définitivement",
  ],
  ["deplacer", "1 fil déplacé", "3 fils déplacés"],
  ["copier", "1 fil copié", "3 fils copiés"],
  [
    "vers_indesirables",
    "1 fil placé dans les indésirables",
    "3 fils placés dans les indésirables",
  ],
  [
    "sortir_des_indesirables",
    "1 fil sorti des indésirables",
    "3 fils sortis des indésirables",
  ],
  ["changer_destination", "1 fil classé", "3 fils classés"],
] as const)("%s : « %s », « %s »", (type, un, trois) => {
  expect(annonceDepart(type, 1)).toBe(un);
  expect(annonceDepart(type, 3)).toBe(trois);
});
