import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import { type CleLibelle, t } from "../../i18n";
import { Icone, type NomIcone } from "../../icons/Icone";
import { PERIODES, type Periode } from "../../sync/recyclage";
import type { Destination, Fiche } from "./api";
import type { Modification } from "./Edition";
import s from "./fiche.module.css";

type Choix = "alerte" | "tri" | "etiquette" | "recyclage";
const destinations: Record<Destination, [NomIcone, CleLibelle, CleLibelle]> = {
  reception: ["etoile", "inbox", "personAtInbox"],
  flux: ["flux", "feed", "personAtFeed"],
  justificatifs: ["justificatifs", "paperTrail", "personAtPaper"],
  refus: ["retirer", "personReject", "personBlocked"],
};
const delais: Record<Periode, CleLibelle> = {
  30: "recycling30",
  90: "recycling90",
  730: "recycling730",
};
const options = Object.keys(destinations) as Destination[];

function Symbole(props: { nom: NomIcone }) {
  return (
    <span aria-hidden="true">
      <Icone nom={props.nom} libelle={t("personSettings")} />
    </span>
  );
}

function Option(props: {
  nom: NomIcone;
  texte: string;
  actif: boolean;
  choisir: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.actif ? "true" : "false"}
      onClick={props.choisir}
    >
      <Symbole nom={props.nom} />
      {props.texte}
    </button>
  );
}

function Classement(props: {
  fiche: Fiche;
  changer: (etiquette: string) => void;
}) {
  let saisie!: HTMLInputElement;
  return (
    <>
      <h3>{t("personLabel")}</h3>
      <For each={props.fiche.etiquettes}>
        {(e) => (
          <button
            type="button"
            class={s.libelle}
            aria-pressed={e === props.fiche.profil.etiquette ? "true" : "false"}
            onClick={() => props.changer(e)}
          >
            <Symbole nom="etiquette" />
            {e}
          </button>
        )}
      </For>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (saisie.value.trim()) props.changer(saisie.value.trim());
        }}
      >
        <input
          ref={saisie}
          required
          maxlength={32}
          placeholder={t("personNewLabel")}
          aria-label={t("personNewLabel")}
        />
        <button type="submit" aria-label={t("save")}>
          <Symbole nom="ajouter" />
        </button>
      </form>
      <Show when={props.fiche.profil.etiquette}>
        <button
          type="button"
          class={s.libelle}
          onClick={() => props.changer("")}
        >
          {t("personNoLabel")}
        </button>
      </Show>
      <p>{t("personTagHint")}</p>
    </>
  );
}

export function Actions(
  props: Modification & {
    fiche: Fiche;
    trier: (d: Destination) => void;
    alerte: (actif: boolean) => void;
    recycler: (d: Periode | null) => void;
    note: () => void;
  },
) {
  const [ouvert, ouvrir] = createSignal<Choix>();
  let barre!: HTMLDivElement;
  function fermer(e: Event) {
    if (!barre.contains(e.target as Node)) ouvrir(undefined);
  }
  function echapper(e: KeyboardEvent) {
    if (e.key === "Escape" && ouvert()) {
      barre.querySelector<HTMLButtonElement>("[aria-expanded=true]")?.focus();
      ouvrir(undefined);
    }
  }
  onSettled(() => {
    document.addEventListener("pointerdown", fermer);
    document.addEventListener("focusin", fermer);
    document.addEventListener("keydown", echapper);
    return () => {
      document.removeEventListener("pointerdown", fermer);
      document.removeEventListener("focusin", fermer);
      document.removeEventListener("keydown", echapper);
    };
  });
  const cible = () => {
    const d = props.fiche.decision;
    if (!d || d.etat === "en_attente") return undefined;
    return d.etat === "refuse" ? "refus" : d.destination;
  };
  function Menu(p: {
    id: Choix;
    nom: NomIcone;
    texte: string;
    children: JSX.Element;
  }) {
    const actif = () => ouvert() === p.id;
    return (
      <div class={s.menu} data-menu={p.id}>
        <button
          type="button"
          aria-expanded={actif() ? "true" : "false"}
          onClick={() => ouvrir(actif() ? undefined : p.id)}
        >
          <Symbole nom={p.nom} />
          {p.texte}
        </button>
        <Show when={actif()}>
          <fieldset
            ref={(menu) =>
              queueMicrotask(() => menu.scrollIntoView?.({ block: "nearest" }))
            }
            disabled={props.occupe}
            class={s.fenetre}
            aria-label={p.texte}
          >
            {p.children}
          </fieldset>
        </Show>
      </div>
    );
  }
  function choisir<T>(action: (choix: T) => void, valeur: T) {
    ouvrir(undefined);
    action(valeur);
  }
  const son = () => props.profil.notifier;
  const jours = () => props.fiche.jours;
  const tri = () => destinations[cible() ?? "reception"];
  return (
    <div class={s.barre} ref={barre}>
      <Menu
        id="alerte"
        nom={son() ? "cloche" : "silence"}
        texte={t(son() ? "personOn" : "personOff")}
      >
        <h3>{t("personNotifyTitle")}</h3>
        <div class={s.grille}>
          <Option
            nom="silence"
            texte={t("personMute")}
            actif={!son()}
            choisir={() => choisir(props.alerte, false)}
          />
          <Option
            nom="cloche"
            texte={t("personNotify")}
            actif={son()}
            choisir={() => choisir(props.alerte, true)}
          />
        </div>
        <p>{t("personNotifyHint")}</p>
      </Menu>
      <Menu
        id="tri"
        nom={tri()[0]}
        texte={t(cible() ? tri()[2] : "personNewDelivery")}
      >
        <h3>
          {t("personDeliverTo")} <bdi>{props.fiche.adresse}</bdi>
        </h3>
        <div class={s.grille}>
          <For each={options}>
            {(d) => (
              <Option
                nom={destinations[d][0]}
                texte={t(destinations[d][1])}
                actif={cible() === d}
                choisir={() => choisir(props.trier, d)}
              />
            )}
          </For>
        </div>
        <h3>{t("personDisplay")}</h3>
        <div class={s.grille}>
          <Option
            nom="reglages"
            texte={t("personSeparate")}
            actif={!props.profil.grouper}
            choisir={() => choisir(props.modifier, { grouper: false })}
          />
          <Option
            nom="archive"
            texte={t("personGrouped")}
            actif={props.profil.grouper}
            choisir={() => choisir(props.modifier, { grouper: true })}
          />
        </div>
        <p>{t("personGroupSummary")}</p>
      </Menu>
      <Menu
        id="etiquette"
        nom="etiquette"
        texte={props.profil.etiquette || t("personFile")}
      >
        <Classement
          fiche={props.fiche}
          changer={(etiquette) => choisir(props.modifier, { etiquette })}
        />
      </Menu>
      <Menu
        id="recyclage"
        nom="recyclage"
        texte={t(jours() ? delais[jours() as Periode] : "personRecycle")}
      >
        <h3>
          {t("personRecycleDelay")} <bdi>{props.fiche.adresse}</bdi>
        </h3>
        <div class={s.grille}>
          <Option
            nom="fermer"
            texte={t("personNoRecycle")}
            actif={!jours()}
            choisir={() => choisir(props.recycler, null)}
          />
          <For each={PERIODES}>
            {(p) => (
              <Option
                nom="recyclage"
                texte={t(delais[p])}
                actif={jours() === p}
                choisir={() => choisir(props.recycler, p)}
              />
            )}
          </For>
        </div>
        <p>{t("personRecycleHint")}</p>
        <p>{t("personRecycleDefault")}</p>
      </Menu>
      <button
        type="button"
        onClick={() => {
          ouvrir(undefined);
          props.note();
        }}
      >
        <Symbole nom="note" />
        {t(props.profil.note ? "personEditNote" : "personNote")}
      </button>
    </div>
  );
}
