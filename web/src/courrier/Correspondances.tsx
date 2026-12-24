import { createMemo, For, Show } from "solid-js";
import { t } from "../i18n";
import type { Demande, Resultat } from "../sync/recherche";
import vue from "./recherche.module.css";

function normaliser(texte: string) {
  return texte.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function mots(texte: string) {
  return normaliser(texte).match(/[\p{L}\p{N}]+/gu) || [];
}

export function motsVisibles(demande: Demande) {
  const filtres = demande.filtres || {};
  return [
    ...new Set(
      mots(
        [
          demande.requete,
          filtres.aussi,
          filtres.expression,
          filtres.objet,
          filtres.expediteur,
          filtres.texte,
          filtres.destinataire,
          filtres.piece,
        ].join(" "),
      ),
    ),
  ];
}

/** Conserve la casse et les accents du courrier, sans transformer son contenu en balisage. */
export function Passage(props: { texte: string; mots: string[] }) {
  const contenu = () =>
    props.texte.split(/([\p{L}\p{N}][\p{L}\p{N}\p{M}]*)/u).map((partie, i) => {
      if (i % 2 === 0) return partie;
      const mot = normaliser(partie);
      const trouve = props.mots.some(
        (debut) => mot === debut || (debut.length > 1 && mot.startsWith(debut)),
      );
      return trouve ? <mark>{partie}</mark> : partie;
    });
  return <>{contenu()}</>;
}

/** Même périmètre et même tri que les messages, sans requête vers un annuaire. */
export function correspondants(resultats: Resultat[], requete: string) {
  const termes = mots(requete);
  const personnes = new Map<string, { nom: string | null; adresse: string }>();
  if (!termes.length) return [];
  for (const {
    expediteur: { nom, adresse },
  } of resultats) {
    if (!adresse) continue;
    const cle = adresse.toLowerCase();
    if (personnes.has(cle)) continue;
    const champs = mots([nom, adresse].join(" "));
    if (
      termes.every((terme) => champs.some((champ) => champ.startsWith(terme)))
    ) {
      personnes.set(cle, { nom, adresse });
      if (personnes.size === 4) break;
    }
  }
  return [...personnes.values()];
}

export function Correspondants(props: {
  demande: Demande;
  resultats: Resultat[];
  mots: string[];
  filtrer: (demande: Demande) => void;
}) {
  const personnes = createMemo(() =>
    correspondants(props.resultats, props.demande.requete),
  );
  function choisir(adresse: string) {
    props.filtrer({
      ...props.demande,
      enLigne: false,
      filtres: { ...props.demande.filtres, expediteur: adresse },
    });
  }
  return (
    <Show when={!props.demande.filtres?.expediteur && personnes().length}>
      <section class={vue.personnes}>
        <h2>{t("searchPeople")}</h2>
        <div>
          <For each={personnes()}>
            {({ nom, adresse }) => (
              <button
                type="button"
                onClick={() => choisir(adresse)}
                title={adresse}
                aria-label={`${t("searchFilterSender")} ${[nom, adresse].join(" ")}`}
              >
                <Show when={nom}>
                  {(identite) => (
                    <strong>
                      <Passage texte={identite()} mots={props.mots} />
                    </strong>
                  )}
                </Show>
                <span>
                  <Passage texte={adresse} mots={props.mots} />
                </span>
              </button>
            )}
          </For>
        </div>
      </section>
    </Show>
  );
}
