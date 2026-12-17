import { fireEvent, render, within } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import { AideClavier, nomTouche } from "./Aide";

ouvrirLesDialogues();

it("nomme les touches comme le clavier les imprime", () => {
  expect(nomTouche("h")).toBe("H");
  expect(nomTouche("/")).toBe("/");
  expect(nomTouche("arrowdown")).toBe("Flèche bas");
  expect(nomTouche("arrowup")).toBe("Flèche haut");
  expect(nomTouche("escape")).toBe("Échap");
  expect(nomTouche("enter")).toBe("Entrée");
  expect(nomTouche("Ctrl")).toBe("Ctrl");
});

it("présente chaque raccourci à son lieu, puis les gestes de la rédaction et des fenêtres", () => {
  const fermer = vi.fn();
  const vue = render(() => <AideClavier fermer={fermer} />);
  const fenetre = vue.getByRole("dialog", { name: "Raccourcis clavier" });
  const sections = Array.from(fenetre.querySelectorAll("section")).map(
    (section) => [
      section.querySelector("h3")?.textContent,
      Array.from(section.querySelectorAll("dl > div")).map(
        (ligne) =>
          `${ligne.querySelector("dt")?.textContent} : ${ligne.querySelector("dd")?.textContent}`,
      ),
    ],
  );
  expect(sections).toEqual([
    [
      "Partout, hors des champs de saisie",
      [
        "H : Ouvrir ou fermer le menu",
        "S ou / : Rechercher",
        "W ou C : Écrire un message",
        "? : Afficher ces raccourcis",
      ],
    ],
    [
      "Dans une liste",
      [
        "J ou Flèche bas : Aller à la ligne suivante",
        "K ou Flèche haut : Aller à la ligne précédente",
        "X : Sélectionner la ligne",
        "Maj + J ou Maj + Flèche bas : Étendre la sélection à la ligne suivante",
        "Maj + K ou Maj + Flèche haut : Étendre la sélection à la ligne précédente",
        "Ctrl + A ou Cmd + A : Sélectionner toutes les lignes affichées",
        "Échap : Vider la sélection",
        "L : Ranger la sélection dans Répondre plus tard",
        "A : Mettre la sélection de côté",
        "Maj + I : Marquer la sélection comme lue",
        "Maj + U : Marquer la sélection comme non lue",
        "E : Archiver la sélection",
        "Suppr ou # : Supprimer la sélection",
        "F : Transférer la lettre du Flux",
        "Entrée : Ouvrir la ligne",
        "Maj + clic : Sélectionner toutes les lignes jusqu’à celle-ci",
        "Ctrl + clic ou Cmd + clic : Sélectionner la ligne sans l’ouvrir",
      ],
    ],
    [
      "Dans un fil",
      [
        "R : Répondre",
        "L : Répondre plus tard",
        "A : Mettre de côté",
        "E : Archiver le fil",
        "M : Afficher les actions supplémentaires",
        "Échap : Revenir à la liste",
      ],
    ],
    [
      "En rédaction",
      [
        "Ctrl + S ou Cmd + S : Enregistrer le brouillon",
        "Ctrl + Entrée ou Cmd + Entrée : Envoyer, si le réglage « Envoyer avec Ctrl ou Cmd + Entrée » est activé",
      ],
    ],
    [
      "Dans une fenêtre ou un menu",
      ["Échap : Fermer et revenir à la commande qui l’a ouvert"],
    ],
  ]);
  // Chaque touche s’écrit dans sa propre case de clavier.
  expect(
    Array.from(fenetre.querySelectorAll("dt"))[0].querySelectorAll("kbd"),
  ).toHaveLength(1);
  expect(
    Array.from(fenetre.querySelectorAll("dt")).at(-2)?.querySelectorAll("kbd"),
  ).toHaveLength(4);
  // Échap, ou Fermer, rendent la main.
  fireEvent(fenetre, new Event("cancel", { cancelable: true }));
  fireEvent.click(within(fenetre).getByRole("button", { name: "Fermer" }));
  expect(fermer).toHaveBeenCalledTimes(2);
});
