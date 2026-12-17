import { createRouter } from "@solidjs/router";
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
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

function former(a: AccesFormation) {
  history.replaceState(null, "", "/formation");
  const invitation = creerInvitationFormation(a);
  const Routeur = createRouter({
    routes: [
      {
        path: "/formation",
        component: () => <Formation invitation={invitation} />,
      },
      { path: "/reception", component: () => <h1>Réception</h1> },
    ],
  });
  return render(() => <Routeur />);
}

const reponse = (debut: RegExp) => ({ name: debut });

it("forme au tri sur trois lettres d’exemple, puis récapitule les deux manières de classer", async () => {
  const a = acces();
  const vue = former(a);
  await vue.findByRole("heading", {
    name: "Comment décririez-vous la lettre ci-dessous ?",
    level: 1,
  });
  // Une personne : la Réception.
  vue.getByRole("heading", { name: "Dîner samedi chez nous ?" });
  fireEvent.click(vue.getByRole("button", reponse(/^« C’est une personne/)));
  expect((await vue.findByRole("status")).textContent).toBe(
    "Exactement. Ces lettres vont dans la Réception.",
  );
  // La réponse donnée est enfoncée ; les autres attendent la lettre suivante.
  expect(
    vue
      .getByRole("button", reponse(/^« C’est une personne/))
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    vue
      .getByRole("button", reponse(/^« C’est une lettre d’information/))
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(
    vue.getByRole("button", reponse(/^« C’est une lettre d’information/)),
  ).toHaveProperty("disabled", true);
  fireEvent.click(vue.getByRole("button", { name: "Suivante" }));
  // Une lettre d’information : le Flux, même après une mauvaise réponse.
  await vue.findByRole("heading", { name: "Les nouvelles de décembre" });
  expect(vue.queryByRole("status")).toBeNull();
  fireEvent.click(vue.getByRole("button", reponse(/^« C’est un reçu/)));
  expect((await vue.findByRole("status")).textContent).toBe(
    "Pas tout à fait. Ces lettres vont dans le Flux, à lire quand on veut.",
  );
  fireEvent.click(vue.getByRole("button", { name: "Suivante" }));
  await vue.findByRole("heading", {
    name: "Votre commande n° 48213 est confirmée",
  });
  fireEvent.click(vue.getByRole("button", reponse(/^« C’est un reçu/)));
  expect((await vue.findByRole("status")).textContent).toBe(
    "Exactement. Ces lettres vont dans les Justificatifs, à retrouver au besoin.",
  );
  fireEvent.click(vue.getByRole("button", { name: "Suivante" }));
  await vue.findByRole("heading", { name: "Vous avez compris", level: 1 });
  vue.getByRole("heading", { name: "La manière automatique", level: 2 });
  vue.getByRole("heading", { name: "La manière manuelle", level: 2 });
  expect(a.terminer).not.toHaveBeenCalled();
  fireEvent.click(vue.getByRole("button", { name: "Compris, merci" }));
  await vue.findByRole("heading", { name: "Réception" });
  expect(a.terminer).toHaveBeenCalledTimes(1);
});

it("se termine plus tôt, même quand le service ne répond pas", async () => {
  const a = acces();
  a.terminer.mockRejectedValueOnce(new Error("panne"));
  const vue = former(a);
  fireEvent.click(
    await vue.findByRole("button", { name: "Terminer la formation" }),
  );
  await vue.findByRole("heading", { name: "Réception" });
  expect(a.terminer).toHaveBeenCalledTimes(1);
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
    name: /Apprenez à trier votre courrier/,
  });
  expect(lien.getAttribute("href")).toBe("/formation");
  // Revenir d’un fil à la liste réaffiche l’invitation sans la redemander.
  vue.unmount();
  const retour = render(() => <InvitationFormation invitation={invitation} />);
  await retour.findByRole("link", { name: /Apprenez à trier/ });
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
