import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { brouillonsDe } from "../sync/brouillons-api";
import type { Lectures } from "../sync/lecture";
import type { FilRecu } from "../sync/reception-unifiee";
import { creerRedactions, type Redaction } from "../sync/redaction";
import Editeur from "./Editeur";
import { EtatEnvoi } from "./Envoi";
import { EtiquetteBoite, type Repere } from "./Etiquettes";
import { nomDe, objetDe } from "./Ligne";
import styles from "./reponses.module.css";
import { texteEnHtml } from "./texte";

interface EnvoiCommun {
  texte: string;
  html: string;
  fichiers: File[];
}

export default function ReponseCommune(props: {
  fils: FilRecu[];
  lecturesDe: (compte: number) => Lectures;
  reperes: Map<number, Repere>;
}) {
  const [ecartes, ecarter] = createSignal<FilRecu[]>([]);
  const inclus = createMemo(() => {
    const exclus = new Set(ecartes());
    return props.fils.filter((f) => !exclus.has(f));
  });
  const [texte, rediger] = createSignal("");
  const [fichiers, joindre] = createSignal<File[]>([]);
  const [outils, montrer] = createSignal(false);
  const [envoi, lancer] = createSignal<EnvoiCommun>();
  const [rang, avancer] = createSignal(0);
  let html = "";
  let choix!: HTMLInputElement;
  function envoyer() {
    lancer({ texte: texte(), html, fichiers: fichiers() });
  }
  return (
    <>
      <section class={styles.commune} aria-label={t("replyInOrderAnswer")}>
        <div
          class={styles.edition}
          data-vide={texte() ? undefined : "true"}
          inert={Boolean(envoi())}
        >
          <Editeur
            initial=""
            libelle={t("replyInOrderAnswer")}
            outils={outils}
            changer={(miseEnForme, valeur) => {
              html = miseEnForme;
              rediger(valeur);
            }}
          />
        </div>
        <div class={styles.pieces}>
          <For each={fichiers()}>
            {(f) => (
              <button
                type="button"
                disabled={Boolean(envoi())}
                onClick={() => joindre((l) => l.filter((piece) => piece !== f))}
              >
                {f.name} ×
              </button>
            )}
          </For>
        </div>
        <Show
          when={!envoi()}
          fallback={
            <p role="status">
              {rang()} {t("replyInOrderOutOf")} {inclus().length}
            </p>
          }
        >
          <div class={styles.outils}>
            <button
              type="button"
              class={styles.envoyer}
              disabled={!texte().trim() || !inclus().length}
              onClick={envoyer}
            >
              {t("togetherSend")}
            </button>
            <input
              ref={choix}
              hidden
              type="file"
              multiple
              aria-label={t("attachFile")}
              onChange={(e) => {
                const el = e.currentTarget;
                if (el.files) {
                  const ajouts = Array.from(el.files);
                  joindre((f) => [...f, ...ajouts]);
                }
                el.value = "";
              }}
            />
            <button
              type="button"
              aria-label={t("attachFile")}
              title={t("attachFile")}
              onClick={() => choix.click()}
            >
              <Icone nom="pieceJointe" libelle={t("attachFile")} />
            </button>
            <button
              type="button"
              aria-label={t("formatting")}
              title={t("formatting")}
              aria-pressed={outils() ? "true" : "false"}
              onClick={() => montrer(!outils())}
            >
              <u>A</u>
            </button>
          </div>
        </Show>
      </section>
      <h2 class={styles.destinations}>{t("togetherRecipients")}</h2>
      <ul class={styles.lot}>
        <For each={inclus()} fallback={<li>{t("togetherNone")}</li>}>
          {(fil, index) => (
            <li>
              <span>
                <strong>{objetDe(fil)} →</strong> {nomDe(fil)}{" "}
                <Show when={fil.expediteur.nom}>
                  &lt;{fil.expediteur.adresse}&gt;
                </Show>{" "}
                <Show when={props.reperes.get(fil.compte)}>
                  {(b) => <EtiquetteBoite boite={b()} />}
                </Show>
              </span>
              <Show
                when={envoi()}
                fallback={
                  <button
                    type="button"
                    onClick={() => ecarter((l) => [...l, fil])}
                  >
                    <span aria-hidden="true">⊗ </span>
                    {t("togetherExclude")}
                  </button>
                }
              >
                {(lot) => (
                  <Show when={index() <= rang()}>
                    <Expedition
                      fil={fil}
                      lot={lot()}
                      lectures={props.lecturesDe(fil.compte)}
                      suivante={() => avancer((n) => n + 1)}
                    />
                  </Show>
                )}
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={ecartes().length && !envoi()}>
        <h2 class={styles.destinations}>{t("togetherExcluded")}</h2>
        <ul class={styles.lot}>
          <For each={ecartes()}>
            {(fil) => (
              <li>
                <span>{objetDe(fil)}</span>
                <button
                  type="button"
                  onClick={() => ecarter((l) => l.filter((f) => f !== fil))}
                >
                  {t("togetherInclude")}
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  );
}

/** L’envoi commun est une série de réponses indépendantes. Ne jamais écraser une
 * réponse personnelle en cours, ni refaire partir les fils déjà pris en charge. */
function Expedition(props: {
  fil: FilRecu;
  lot: EnvoiCommun;
  lectures: Lectures;
  suivante: () => void;
}) {
  const { fil, lot } = props;
  const [reponse, preparer] = createSignal<Redaction>();
  const [erreur, signaler] = createSignal("");
  const [adresse, confirmer] = createSignal<{
    cible: string;
    brouillon: Redaction;
  }>();
  const [remplie, remplir] = createSignal<Redaction>();
  let terminee = false;
  function finir(message = "") {
    signaler(message);
    if (!terminee) props.suivante();
    terminee = true;
  }
  onSettled(() => {
    const entree = props.lectures.fil(fil.id);
    let active = true;
    void entree.recharger().then(() => {
      if (!active) return;
      const etat = entree.etat();
      const lettre =
        etat.statut === "pret" && !etat.perime
          ? etat.valeur.filter((m) => !m.dossier_corbeille).at(-1)
          : undefined;
      if (
        lettre?.pile !== "repondre_plus_tard" ||
        (fil.message && fil.message !== lettre.id)
      )
        return finir(t("togetherSkipped"));
      const redactions = creerRedactions(
        brouillonsDe(fil.compte),
        undefined,
        undefined,
        fil.compte,
      );
      preparer(redactions.repondre(lettre.id, "reply"));
    });
    return () => {
      active = false;
      reponse()?.fermer();
    };
  });
  function composer(r: Redaction) {
    confirmer(undefined);
    const c = r.contenu();
    r.modifier({
      format: "html",
      texte: lot.texte + c.texte,
      html: lot.html + (c.html || texteEnHtml(c.texte)),
    });
    r.joindre(lot.fichiers);
    remplir(r);
  }
  createEffect(
    () => {
      const r = reponse();
      if (r && r.etat() !== "chargement") return r;
    },
    (r) => {
      if (!r) return;
      if (r.etat() !== "pret") return finir(t("replyUnavailable"));
      const cible = r
        .contenu()
        .destinataires.to.map((d) => d.address)
        .join(", ");
      if (!cible) return finir(t("sendAddresses"));
      if (cible !== fil.expediteur.adresse) {
        confirmer({ cible, brouillon: r });
        finir();
      } else composer(r);
    },
  );
  createEffect(
    () => {
      const r = remplie();
      if (r && !r.pieces.liste().some((p) => p.etat === "transfert")) return r;
    },
    (r) => {
      if (!r) return;
      remplir(undefined);
      if (r.pieces.liste().some((p) => p.etat !== "complete"))
        return finir(t("sendAttachments"));
      void r.envoi.envoyer({ sortirDeLaPile: true }).then(() => finir());
    },
  );
  return (
    <div class={styles.resultat}>
      <Show when={erreur()}>
        {(message) => <span role="alert">{message()}</span>}
      </Show>
      <Show when={adresse()}>
        {(cible) => (
          <>
            <p>{t("togetherChanged")}</p>
            <button type="button" onClick={() => composer(cible().brouillon)}>
              {t("send")} · {cible().cible}
            </button>
          </>
        )}
      </Show>
      <Show when={reponse()?.envoi}>
        {(envoi) => (
          <Show
            when={envoi().verrouille()}
            fallback={
              <Show when={!adresse() && !erreur()}>
                <Show
                  when={envoi().etat() !== "objet"}
                  fallback={
                    <button
                      type="button"
                      onClick={() =>
                        void envoi().envoyer({
                          sortirDeLaPile: true,
                          sansObjet: true,
                        })
                      }
                    >
                      {t("sendWithoutSubject")}
                    </button>
                  }
                >
                  <span role="status">
                    {envoi().erreur() ||
                      t(
                        envoi().etat() === "refuse"
                          ? "sendRefused"
                          : envoi().etat() === "annule"
                            ? "cancelled"
                            : "togetherPreparing",
                      )}
                  </span>
                </Show>
              </Show>
            }
          >
            <EtatEnvoi envoi={envoi()} />
          </Show>
        )}
      </Show>
    </div>
  );
}
