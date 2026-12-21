import { createRouter } from "@solidjs/router";
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { AccesFormation } from "../sync/formation";
import Formation, {
  creerInvitationFormation,
  InvitationFormation,
} from "./Formation";

afterEach(() => {
  history.replaceState(null, "", "/");
});

function acces(terminee = false) {
  return {
    lire: vi.fn(async () => ({ terminee })),
    terminer: vi.fn(async () => {}),
  } satisfies AccesFormation;
}

function former(a: AccesFormation, etat: { retour: string } | null = null) {
  history.replaceState(etat, "", "/formation");
  const invitation = creerInvitationFormation(a);
  const Routeur = createRouter({
    routes: [
      {
        path: "/formation",
        component: () => <Formation invitation={invitation} />,
      },
      {
        path: "/nouveaux-expediteurs",
        component: () => <h1>Nouveaux expéditeurs</h1>,
      },
      { path: "/reception", component: () => <h1>Réception</h1> },
    ],
  });
  return render(() => <Routeur />);
}

it("présente les trois destinations et les deux gestes sans quiz ni accès aux mails", async () => {
  const a = acces();
  const vue = former(a);
  await vue.findByRole("heading", { name: "Où ranger vos mails ?", level: 1 });
  expect(
    vue.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
  ).toEqual([
    "Réception",
    "Flux",
    "Justificatifs",
    "Pour un expéditeur",
    "Pour un seul fil",
  ]);
  expect(vue.getByRole("main").textContent).toContain(
    "ceux déjà dans la Réception.",
  );
  expect(vue.getByRole("main").textContent).toContain(
    "sans modifier cette règle.",
  );
  expect(vue.queryByRole("article")).toBeNull();
  expect(a.lire).not.toHaveBeenCalled();
  expect(a.terminer).not.toHaveBeenCalled();
  fireEvent.click(
    vue.getByRole("button", { name: "Voir les nouveaux expéditeurs" }),
  );
  await vue.findByRole("heading", { name: "Nouveaux expéditeurs" });
  expect(a.terminer).toHaveBeenCalledTimes(1);
});

it("rend la Réception depuis un lien direct sans attendre le réseau", async () => {
  const a = acces();
  let refuser!: (erreur: Error) => void;
  a.terminer.mockReturnValueOnce(
    new Promise((_, rejet) => {
      refuser = rejet;
    }),
  );
  const vue = former(a);
  const longueur = history.length;
  fireEvent.click(await vue.findByRole("button", { name: "J’ai compris" }));
  await vue.findByRole("heading", { name: "Réception" });
  expect(a.terminer).toHaveBeenCalledTimes(1);
  refuser(new Error("panne"));
  // Depuis un lien direct, le bouton Précédent ne doit pas rouvrir le guide.
  expect(history.length).toBe(longueur);
});

it("réutilise l’historique quand le guide a été ouvert depuis le tri", async () => {
  const a = acces();
  const vue = former(a, { retour: "/nouveaux-expediteurs" });
  const ouvrir = await vue.findByRole("button", {
    name: "Voir les nouveaux expéditeurs",
  });
  const retour = vi.spyOn(history, "go").mockImplementation(() => {});
  try {
    fireEvent.click(ouvrir);
    await waitFor(() => expect(retour).toHaveBeenCalledWith(-1));
    expect(a.terminer).toHaveBeenCalledTimes(1);
  } finally {
    retour.mockRestore();
  }
});

function inviter(a: AccesFormation) {
  const invitation = creerInvitationFormation(a);
  const vue = render(() => <InvitationFormation invitation={invitation} />);
  return { vue, invitation };
}

it("invite à la formation en tête de la Réception tant qu’elle n’est pas terminée", async () => {
  const proposee = acces(false);
  const { vue, invitation } = inviter(proposee);
  const lien = await vue.findByRole("link", {
    name: "Guide du tri",
  });
  expect(lien.getAttribute("href")).toBe("/formation");
  expect(lien.closest("[data-lettre]")).toBeNull();
  expect(lien.textContent).not.toContain("De Pli");
  // Revenir d’un fil à la liste réaffiche l’invitation sans la redemander.
  vue.unmount();
  const retour = render(() => <InvitationFormation invitation={invitation} />);
  await retour.findByRole("link", { name: "Guide du tri" });
  expect(proposee.lire).toHaveBeenCalledTimes(1);
  // Terminée, elle s’efface aussitôt.
  await invitation.terminer();
  await waitFor(() => expect(retour.container.textContent).toBe(""));
  expect(proposee.terminer).toHaveBeenCalledTimes(1);
  const faite = acces(true);
  const autre = inviter(faite);
  await waitFor(() => expect(faite.lire).toHaveBeenCalled());
  expect(autre.vue.container.textContent).toBe("");
  const enPanne = {
    lire: vi.fn(async () => {
      throw new Error("panne");
    }),
    terminer: vi.fn(),
  };
  const troisieme = inviter(enPanne);
  await waitFor(() => expect(enPanne.lire).toHaveBeenCalled());
  expect(troisieme.vue.container.textContent).toBe("");
});

it("ignore une réponse en retard quand le guide vient d’être terminé", async () => {
  let rendre!: (etat: { terminee: boolean }) => void;
  const lecture = new Promise<{ terminee: boolean }>((suite) => {
    rendre = suite;
  });
  const a = acces();
  a.lire.mockReturnValueOnce(lecture);
  const { vue, invitation } = inviter(a);
  await waitFor(() => expect(a.lire).toHaveBeenCalledTimes(1));
  await invitation.terminer();
  rendre({ terminee: false });
  await lecture;
  flush();
  expect(invitation.proposee()).toBe(false);
  expect(vue.queryByRole("link")).toBeNull();
});
