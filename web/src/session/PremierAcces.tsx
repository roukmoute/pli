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
import type { Session } from "../sync/session";

const Visite = lazy(() => import("./installation/Visite"));

export function PremierAcces(props: {
  session: Session;
  attente: string;
  children: (lettres: Accessor<Conseil[]>) => JSX.Element;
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
  return (
    <Show when={proposer && !suite()} fallback={props.children(lettres)}>
      <Loading fallback={<p role="status">{props.attente}</p>}>
        <Visite adresse={props.session.address} terminer={terminer} />
      </Loading>
    </Show>
  );
}
