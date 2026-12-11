import { createSignal, For, onSettled, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import {
  type AccesRegles,
  type Condition,
  type EtatRegles,
  type Issue,
  type Refus,
  type Regle,
  regles,
} from "../sync/regles";
import type { Etat } from "../sync/ressource";
import { dossiersDeDestination } from "../sync/roles";
import type { Dossier } from "../sync/vues";
import layout from "./courrier.module.css";
import { nomDossier } from "./noms";
import styles from "./regles.module.css";

type Vocabulaire = readonly (readonly [string, CleLibelle])[];

const CHAMPS: Vocabulaire = [
  ["from", "rulesFrom"],
  ["to", "rulesTo"],
  ["subject", "rulesSubject"],
  ["cc", "rulesCc"],
  ["reply-to", "rulesReplyTo"],
  ["body", "rulesBody"],
  ["size", "rulesSize"],
  ["x-infomaniak-type", "rulesType"],
];
const COMPARAISONS: Vocabulaire = [
  ["contains", "rulesContains"],
  ["not contains", "rulesNotContains"],
  ["is", "rulesIs"],
  ["not is", "rulesIsNot"],
  ["begin", "rulesBegins"],
  ["not begin", "rulesNotBegins"],
  ["end", "rulesEnds"],
  ["not end", "rulesNotEnds"],
  ["matches", "rulesMatches"],
  ["not matches", "rulesNotMatches"],
  ["over", "rulesOver"],
  ["under", "rulesUnder"],
];
const ACTIONS: Vocabulaire = [
  ["move", "rulesMove"],
  ["copy", "rulesCopy"],
  ["flag_seen", "rulesSeen"],
  ["forward", "rulesForward"],
  ["discard", "rulesDiscard"],
  ["stop", "rulesStop"],
];
/** Actions dont la cible est un dossier. */
const VERS_DOSSIER = new Set(["move", "copy"]);

const EXPLICATIONS: Record<string, CleLibelle> = {
  acces_absent: "rulesNoAccess",
  jeton_refuse: "rulesTokenRefused",
  droit_manquant: "rulesRightMissing",
  introuvable: "rulesNotFound",
  regle_refusee: "rulesRuleRefused",
  cadence_depassee: "rulesRateLimited",
  hebergeur_indisponible: "rulesHostDown",
};

const moments = new Intl.DateTimeFormat("fr", {
  dateStyle: "medium",
  timeStyle: "short",
});

/** Libellé d’une valeur de l’API ; `not_contains` se dit comme `not contains`. */
export function libelle(vocabulaire: Vocabulaire, valeur: string) {
  const forme = valeur.replace("_", " ");
  const entree = vocabulaire.find(([v]) => v === valeur || v === forme);
  return entree ? t(entree[1]) : valeur;
}

/** Ce que l’écran explique d’un refus : son propre texte, sinon celui du serveur. */
export function explication(refus: Refus) {
  const cle = EXPLICATIONS[refus.code];
  return cle ? t(cle) : refus.message;
}

export function resumeConditions(regle: Regle) {
  const lien = ` ${t(regle.has_all_of ? "rulesAnd" : "rulesOr")} `;
  return regle.conditions
    .map(
      (c) =>
        `${libelle(CHAMPS, c.property)} ${libelle(COMPARAISONS, c.operator)} « ${c.value} »`,
    )
    .join(lien);
}

export function resumeActions(
  regle: Regle,
  nomCible: (chemin: string) => string,
) {
  return regle.actions
    .map((a) => {
      const verbe = libelle(ACTIONS, a.type);
      if (!a.value) return verbe;
      return `${verbe} ${VERS_DOSSIER.has(a.type) ? nomCible(a.value) : a.value}`;
    })
    .join(", ");
}

/** Une ligne du formulaire, repérée par une clé stable pendant la saisie. */
type Ligne<T> = T & { cle: number };
let cles = 0;
const ligne = <T,>(valeur: T): Ligne<T> => ({ ...valeur, cle: ++cles });

interface Brouillon {
  /** Nom de la règle modifiée, nul pour une nouvelle. */
  ancien: string | null;
  regle: Regle;
}

/** Les options d’une liste, plus la valeur courante, non vide, si la liste l’ignore. */
function Options(props: {
  valeurs: readonly (readonly [string, string])[];
  courante: string;
}) {
  const connue = () => props.valeurs.some(([v]) => v === props.courante);
  return (
    <>
      <Show when={props.courante && !connue()}>
        <option value={props.courante} selected>
          {props.courante}
        </option>
      </Show>
      <For each={props.valeurs}>
        {([valeur, texte]) => (
          <option value={valeur} selected={valeur === props.courante}>
            {texte}
          </option>
        )}
      </For>
    </>
  );
}

const traduits = (vocabulaire: Vocabulaire) =>
  vocabulaire.map(([valeur, cle]) => [valeur, t(cle)] as const);

function EditeurRegle(props: {
  brouillon: Brouillon;
  /** Dossiers proposés : chemin et nom affiché. */
  dossiers: readonly (readonly [string, string])[];
  occupe: boolean;
  enregistrer: (ancien: string | null, regle: Regle) => void;
  renoncer: () => void;
}) {
  const depart = props.brouillon.regle;
  const [nom, nommer] = createSignal(depart.name);
  const [active, activer] = createSignal(depart.is_enabled);
  const [toutes, exiger] = createSignal(depart.has_all_of);
  const [conditions, poserConditions] = createSignal(
    depart.conditions.map(ligne),
  );
  const [actions, poserActions] = createSignal(
    depart.actions.map((a) => ligne({ type: a.type, value: a.value ?? "" })),
  );
  const changerCondition = (cle: number, champ: Partial<Condition>) =>
    poserConditions((liste) =>
      liste.map((c) => (c.cle === cle ? { ...c, ...champ } : c)),
    );
  const changerAction = (
    cle: number,
    champ: Partial<{ type: string; value: string }>,
  ) =>
    poserActions((liste) =>
      liste.map((a) => (a.cle === cle ? { ...a, ...champ } : a)),
    );
  const regle = (): Regle => ({
    name: nom().trim(),
    is_enabled: active(),
    has_all_of: toutes(),
    conditions: conditions().map(({ property, operator, value }) => ({
      property,
      operator,
      value,
    })),
    actions: actions().map(({ type, value }) =>
      value ? { type, value } : { type },
    ),
  });
  const titre = props.brouillon.ancien ? t("rulesEditing") : t("rulesNew");
  return (
    <form
      class={styles.editeur}
      aria-label={titre}
      onSubmit={(e) => {
        e.preventDefault();
        props.enregistrer(props.brouillon.ancien, regle());
      }}
    >
      <h2>{titre}</h2>
      <label>
        {t("rulesName")}
        <input
          name="nom"
          required
          value={nom()}
          onInput={(e) => nommer(e.currentTarget.value)}
        />
      </label>
      <fieldset>
        <legend>{t("rulesConditions")}</legend>
        <div class={styles.choix}>
          <label>
            <input
              type="radio"
              name="correspondance"
              checked={toutes()}
              onChange={() => exiger(true)}
            />
            {t("rulesMatchAll")}
          </label>
          <label>
            <input
              type="radio"
              name="correspondance"
              checked={!toutes()}
              onChange={() => exiger(false)}
            />
            {t("rulesMatchAny")}
          </label>
        </div>
        <For each={conditions()} keyed={(c) => c.cle}>
          {(condition, rang) => (
            <div class={styles.ligne} data-condition>
              <label>
                {t("rulesField")}
                <select
                  aria-label={`${t("rulesField")} ${rang() + 1}`}
                  onChange={(e) =>
                    changerCondition(condition().cle, {
                      property: e.currentTarget.value,
                    })
                  }
                >
                  <Options
                    valeurs={traduits(CHAMPS)}
                    courante={condition().property}
                  />
                </select>
              </label>
              <label>
                {t("rulesOperator")}
                <select
                  aria-label={`${t("rulesOperator")} ${rang() + 1}`}
                  onChange={(e) =>
                    changerCondition(condition().cle, {
                      operator: e.currentTarget.value,
                    })
                  }
                >
                  <Options
                    valeurs={traduits(COMPARAISONS)}
                    courante={condition().operator}
                  />
                </select>
              </label>
              <label>
                {t("rulesValue")}
                <input
                  aria-label={`${t("rulesValue")} ${rang() + 1}`}
                  required
                  value={condition().value}
                  onInput={(e) =>
                    changerCondition(condition().cle, {
                      value: e.currentTarget.value,
                    })
                  }
                />
              </label>
              <button
                type="button"
                aria-label={`${t("rulesRemoveCondition")} ${rang() + 1}`}
                disabled={conditions().length === 1}
                onClick={() =>
                  poserConditions((liste) =>
                    liste.filter((c) => c.cle !== condition().cle),
                  )
                }
              >
                ×
              </button>
            </div>
          )}
        </For>
        <button
          type="button"
          onClick={() =>
            poserConditions((liste) => [
              ...liste,
              ligne({ property: "from", operator: "contains", value: "" }),
            ])
          }
        >
          {t("rulesAddCondition")}
        </button>
      </fieldset>
      <fieldset>
        <legend>{t("rulesActions")}</legend>
        <For each={actions()} keyed={(a) => a.cle}>
          {(action, rang) => (
            <div class={styles.ligne} data-action>
              <label>
                {t("rulesAction")}
                <select
                  aria-label={`${t("rulesAction")} ${rang() + 1}`}
                  onChange={(e) =>
                    changerAction(action().cle, {
                      type: e.currentTarget.value,
                      value: "",
                    })
                  }
                >
                  <Options
                    valeurs={traduits(ACTIONS)}
                    courante={action().type}
                  />
                </select>
              </label>
              <Show when={VERS_DOSSIER.has(action().type)}>
                <label>
                  {t("rulesFolder")}
                  <select
                    aria-label={`${t("rulesFolder")} ${rang() + 1}`}
                    required
                    onChange={(e) =>
                      changerAction(action().cle, {
                        value: e.currentTarget.value,
                      })
                    }
                  >
                    <Show when={!action().value}>
                      <option value="" selected />
                    </Show>
                    <Options
                      valeurs={props.dossiers}
                      courante={action().value ?? ""}
                    />
                  </select>
                </label>
              </Show>
              <Show when={action().type === "forward"}>
                <label>
                  {t("rulesAddress")}
                  <input
                    aria-label={`${t("rulesAddress")} ${rang() + 1}`}
                    type="email"
                    required
                    value={action().value ?? ""}
                    onInput={(e) =>
                      changerAction(action().cle, {
                        value: e.currentTarget.value,
                      })
                    }
                  />
                </label>
              </Show>
              <button
                type="button"
                aria-label={`${t("rulesRemoveAction")} ${rang() + 1}`}
                disabled={actions().length === 1}
                onClick={() =>
                  poserActions((liste) =>
                    liste.filter((a) => a.cle !== action().cle),
                  )
                }
              >
                ×
              </button>
            </div>
          )}
        </For>
        <button
          type="button"
          onClick={() =>
            poserActions((liste) => [
              ...liste,
              ligne({ type: "move", value: "" }),
            ])
          }
        >
          {t("rulesAddAction")}
        </button>
      </fieldset>
      <label>
        <input
          type="checkbox"
          checked={active()}
          onChange={(e) => activer(e.currentTarget.checked)}
        />
        {t("rulesEnabled")}
      </label>
      <div class={styles.commandes}>
        <button type="submit" disabled={props.occupe}>
          {t("rulesSave")}
        </button>
        <button type="button" onClick={() => props.renoncer()}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

function FormulaireJeton(props: {
  hebergement: number | null;
  occupe: boolean;
  confier: (jeton: string, hebergement: number) => void;
  renoncer?: () => void;
}) {
  return (
    <form
      class={styles.jeton}
      aria-label={t("rulesTokenTitle")}
      onSubmit={(e) => {
        e.preventDefault();
        const donnees = new FormData(e.currentTarget);
        props.confier(
          String(donnees.get("jeton")),
          Number(donnees.get("hebergement")),
        );
      }}
    >
      <h2>{t("rulesTokenTitle")}</h2>
      <p>{t("rulesTokenHelp")}</p>
      <label>
        {t("rulesToken")}
        <input name="jeton" type="password" autocomplete="off" required />
      </label>
      <label>
        {t("rulesHosting")}
        <input
          name="hebergement"
          type="number"
          min="1"
          step="1"
          required
          value={props.hebergement ?? ""}
        />
      </label>
      <div class={styles.commandes}>
        <button type="submit" disabled={props.occupe}>
          {t("rulesSaveAccess")}
        </button>
        <Show when={props.renoncer}>
          {(renoncer) => (
            <button type="button" onClick={() => renoncer()()}>
              {t("cancel")}
            </button>
          )}
        </Show>
      </div>
    </form>
  );
}

const nouvelle = (dossier: string): Brouillon => ({
  ancien: null,
  regle: {
    name: "",
    is_enabled: true,
    has_all_of: true,
    conditions: [{ property: "from", operator: "contains", value: "" }],
    actions: [{ type: "move", value: dossier }],
  },
});

/**
 * Règles de tri du compte, gérées chez Infomaniak. L’écran montre toujours l’état relu
 * chez l’hébergeur après chaque opération, accordée ou refusée, jamais l’état demandé.
 */
export default function EcranRegles(props: {
  /** Dossiers du compte, à proposer comme cibles. */
  dossiers: { etat: () => Etat<Dossier[]>; charger: () => Promise<void> };
  acces?: AccesRegles;
}) {
  const acces = props.acces ?? regles;
  const [etat, garder] = createSignal<EtatRegles>();
  const [refus, signaler] = createSignal<Refus | null>(null);
  const [panne, tomber] = createSignal(false);
  const [occupe, occuper] = createSignal(false);
  const [brouillon, editer] = createSignal<Brouillon | null>(null);
  const [remplacement, remplacer] = createSignal(false);
  const [suppression, demanderSuppression] = createSignal<string | null>(null);
  const destinations = () => {
    const catalogue = props.dossiers.etat();
    return dossiersDeDestination(catalogue, "reception").map(
      (d) => [d.path, nomDossier(catalogue, d)] as const,
    );
  };
  const nomCible = (chemin: string) =>
    destinations().find(([c]) => c === chemin)?.[1] ?? chemin;

  /** L’opération, puis l’état relu ; `reussite` ne suit qu’une opération accordée. */
  async function executer(
    operation: () => Promise<Issue>,
    reussite?: () => void,
  ) {
    occuper(true);
    try {
      const issue = await operation();
      garder(issue.etat);
      signaler(issue.refus);
      tomber(false);
      if (!issue.refus) reussite?.();
    } catch {
      tomber(true);
    } finally {
      occuper(false);
    }
  }
  onSettled(() => {
    void props.dossiers.charger();
    void executer(acces.lire);
  });
  function deplacer(rang: number, sens: -1 | 1) {
    const noms = (etat()?.regles ?? []).map((r) => r.name);
    [noms[rang], noms[rang + sens]] = [noms[rang + sens], noms[rang]];
    void executer(() => acces.reordonner(noms));
  }
  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("rules")}</h1>
        </header>
        <p>{t("rulesIntro")}</p>
        <Show when={refus()}>
          {(r) => <p role="alert">{explication(r())}</p>}
        </Show>
        <Show when={panne()}>
          <p role="alert">{t("rulesUnavailable")}</p>
        </Show>
        <Show
          when={etat()}
          fallback={
            <Show when={!panne()}>
              <p role="status">{t("rulesLoading")}</p>
            </Show>
          }
        >
          {(e) => (
            <>
              <Show
                when={e().hebergement !== null && !remplacement()}
                fallback={
                  <FormulaireJeton
                    hebergement={e().hebergement}
                    occupe={occupe()}
                    confier={(jeton, hebergement) =>
                      void executer(
                        () => acces.confier(jeton, hebergement),
                        () => remplacer(false),
                      )
                    }
                    renoncer={
                      e().hebergement === null
                        ? undefined
                        : () => remplacer(false)
                    }
                  />
                }
              >
                <div class={styles.acces}>
                  <p>
                    {t("rulesHostingOf")} {e().hebergement}
                  </p>
                  <button type="button" onClick={() => remplacer(true)}>
                    {t("rulesReplaceAccess")}
                  </button>
                  <button
                    type="button"
                    disabled={occupe()}
                    onClick={() => void executer(acces.oublier)}
                  >
                    {t("rulesForgetAccess")}
                  </button>
                </div>
              </Show>
              <Show when={e().hebergement !== null}>
                <Show when={e().relu_a}>
                  {(moment) => (
                    <p class={styles.relecture}>
                      {t("rulesReadAt")}{" "}
                      {moments.format(new Date(moment() * 1000))}
                    </p>
                  )}
                </Show>
                <Show
                  when={brouillon()}
                  fallback={
                    <button
                      type="button"
                      onClick={() =>
                        editer(nouvelle(destinations()[0]?.[0] ?? ""))
                      }
                    >
                      {t("rulesNew")}
                    </button>
                  }
                >
                  {(b) => (
                    <EditeurRegle
                      brouillon={b()}
                      dossiers={destinations()}
                      occupe={occupe()}
                      enregistrer={(ancien, regle) =>
                        void executer(
                          () =>
                            ancien === null
                              ? acces.creer(regle)
                              : acces.modifier(ancien, regle),
                          () => editer(null),
                        )
                      }
                      renoncer={() => editer(null)}
                    />
                  )}
                </Show>
                <Show
                  when={e().regles.length}
                  fallback={<p>{t("rulesNone")}</p>}
                >
                  <ol class={styles.regles}>
                    <For each={e().regles} keyed={(r) => r.name}>
                      {(regle, rang) => (
                        <li>
                          <div class={styles.resume}>
                            <h2>{regle().name}</h2>
                            <p>{resumeConditions(regle())}</p>
                            <p>{resumeActions(regle(), nomCible)}</p>
                          </div>
                          <div class={styles.commandes}>
                            <label>
                              <input
                                type="checkbox"
                                checked={regle().is_enabled}
                                disabled={occupe()}
                                onChange={(ev) => {
                                  const voulue = ev.currentTarget.checked;
                                  // La case montre l’état de l’hébergeur jusqu’à sa relecture.
                                  ev.currentTarget.checked = !voulue;
                                  void executer(() =>
                                    acces.activer(regle().name, voulue),
                                  );
                                }}
                              />
                              {t("rulesEnabled")}
                            </label>
                            <button
                              type="button"
                              aria-label={`${t("rulesUp")} « ${regle().name} »`}
                              disabled={occupe() || rang() === 0}
                              onClick={() => deplacer(rang(), -1)}
                            >
                              {t("rulesUp")}
                            </button>
                            <button
                              type="button"
                              aria-label={`${t("rulesDown")} « ${regle().name} »`}
                              disabled={
                                occupe() || rang() === e().regles.length - 1
                              }
                              onClick={() => deplacer(rang(), 1)}
                            >
                              {t("rulesDown")}
                            </button>
                            <button
                              type="button"
                              aria-label={`${t("rulesEdit")} « ${regle().name} »`}
                              onClick={() =>
                                editer({
                                  ancien: regle().name,
                                  regle: regle(),
                                })
                              }
                            >
                              {t("rulesEdit")}
                            </button>
                            <button
                              type="button"
                              aria-label={`${t("rulesDelete")} « ${regle().name} »`}
                              onClick={() => demanderSuppression(regle().name)}
                            >
                              {t("rulesDelete")}
                            </button>
                          </div>
                          <Show when={suppression() === regle().name}>
                            <div class={styles.confirmation}>
                              <p>
                                {t("rulesDeleteConfirm")} « {regle().name} » ?
                              </p>
                              <button
                                type="button"
                                disabled={occupe()}
                                onClick={() =>
                                  void executer(
                                    () => acces.supprimer(regle().name),
                                    () => demanderSuppression(null),
                                  )
                                }
                              >
                                {t("rulesDelete")}
                              </button>
                              <button
                                type="button"
                                onClick={() => demanderSuppression(null)}
                              >
                                {t("cancel")}
                              </button>
                            </div>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ol>
                </Show>
              </Show>
            </>
          )}
        </Show>
      </div>
    </main>
  );
}
