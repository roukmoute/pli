import type { JSX } from "@solidjs/web";
import {
  type Accessor,
  createSignal,
  Loading,
  lazy,
  Show,
  untrack,
} from "solid-js";
import type { Conseil } from "../sync/bienvenue";
import { type CacheDisque, confirmerAppareil } from "../sync/cache";
import type { Session } from "../sync/session";

const Visite = lazy(() => import("./installation/Visite"));

export function PremierAcces(props: {
  session: Session;
  attente: string;
  cache?: CacheDisque;
  children: (
    lettres: Accessor<Conseil[]>,
    actualiser: (liste: Conseil[]) => void,
  ) => JSX.Element;
}) {
  // Ne pas détourner une pièce jointe, un fil ou un autre lien profond.
  const proposer =
    untrack(() => props.session.bienvenue === "visite") &&
    ["/", "/reception"].includes(location.pathname);
  const [suite, terminer] = createSignal<Conseil[]>();
  const lettres = () => {
    const liste = suite() ?? props.session.bienvenue;
    return Array.isArray(liste) ? liste : [];
  };
  // Le prochain démarrage doit pouvoir afficher immédiatement le courrier
  // en cache, même si la lecture de la session n’a pas encore abouti.
  function actualiser(liste: Conseil[]) {
    if (props.cache?.autorise()) {
      void confirmerAppareil({ ...props.session, bienvenue: liste });
    }
    terminer(liste);
  }
  return (
    <Show
      when={proposer && !suite()}
      fallback={props.children(lettres, actualiser)}
    >
      <Loading fallback={<p role="status">{props.attente}</p>}>
        <Visite adresse={props.session.address} terminer={actualiser} />
      </Loading>
    </Show>
  );
}
