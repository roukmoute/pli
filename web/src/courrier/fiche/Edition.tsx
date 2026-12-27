import DOMPurify from "dompurify";
import { createSignal, Show, untrack } from "solid-js";
import { Avatar } from "../../components/Avatar";
import { t } from "../../i18n";
import Editeur from "../Editeur";
import { type Profil, vignette } from "./api";
import s from "./fiche.module.css";

export interface Modification {
  profil: Profil;
  occupe: boolean;
  annuler: () => void;
  modifier: (delta: Partial<Profil>) => void;
}

export function Edition(
  props: Modification & { origine: string; nom: string },
) {
  const initial = untrack(() => props.profil);
  const [nom, renommer] = createSignal(initial.nom || untrack(() => props.nom));
  const [photo, choisir] = createSignal(initial.photo);
  const [attente, patienter] = createSignal(false);
  const [erreur, signaler] = createSignal(false);
  let fichier!: HTMLInputElement;
  const [principal, changerPrincipal] = createSignal(initial.principal);
  const [autre, changerAutre] = createSignal(initial.autre);
  async function charger(image?: File) {
    if (!image) return;
    signaler(false);
    patienter(true);
    try {
      choisir(await vignette(image));
    } catch {
      signaler(true);
    } finally {
      patienter(false);
      fichier.value = "";
    }
  }
  return (
    <section class={s.edition}>
      <button class={s.contour} type="button" onClick={props.annuler}>
        ← {t("personBack")}
      </button>
      <h1>
        {t("personDetails")}
        <br />
        {props.nom || props.origine}
      </h1>
      <form
        class={s.feuille}
        onSubmit={(e) => {
          e.preventDefault();
          props.modifier({
            nom: nom().trim(),
            photo: photo(),
            principal: principal().trim(),
            autre: autre().trim(),
          });
        }}
      >
        <div class={s.portrait}>
          <Avatar nom={nom() || props.origine} src={photo() || undefined} />
        </div>
        <input
          type="file"
          ref={fichier}
          hidden
          accept="image/png,image/jpeg"
          onChange={(e) => void charger(e.currentTarget.files?.[0])}
        />
        <div class={s.actions}>
          <button
            type="button"
            class={s.contour}
            disabled={attente()}
            onClick={() => fichier.click()}
          >
            {t("personPhoto")}
          </button>
          <Show when={photo()}>
            <button type="button" class={s.simple} onClick={() => choisir("")}>
              {t("personClearPhoto")}
            </button>
          </Show>
        </div>
        <small>{t("personPhotoHint")}</small>
        <Show when={erreur()}>
          <p role="alert">{t("personPhotoError")}</p>
        </Show>
        <label>
          {t("personName")}
          <input
            value={nom()}
            maxlength={100}
            onInput={(e) => renommer(e.currentTarget.value)}
          />
        </label>
        <label>
          {t("personAddress")}
          <input
            type="email"
            onInput={(e) => changerPrincipal(e.currentTarget.value)}
            required
            maxlength={254}
            value={principal()}
          />
        </label>
        <label>
          {t("personOther")}
          <input
            type="email"
            onInput={(e) => changerAutre(e.currentTarget.value)}
            maxlength={254}
            value={autre()}
          />
        </label>
        <small>
          {t("personOrigin")} <bdi>{props.origine}</bdi>.
        </small>
        <button
          class={s.valider}
          type="submit"
          disabled={props.occupe || attente()}
        >
          {t("personSave")}
        </button>
      </form>
      <button
        class={s.simple}
        type="button"
        disabled={props.occupe}
        onClick={() => props.modifier({ masquer: !props.profil.masquer })}
      >
        {t(props.profil.masquer ? "personShow" : "personHide")}
      </button>
    </section>
  );
}

export function Note(props: Modification & { edition: boolean }) {
  return (
    <Show when={props.edition || props.profil.note}>
      <section class={s.note}>
        <h2>{t("personPrivate")}</h2>
        <Show
          when={props.edition}
          fallback={
            <Show when={props.profil.note} keyed>
              {(texte) => (
                <div
                  class={s.memo}
                  ref={(zone) =>
                    zone.replaceChildren(
                      DOMPurify.sanitize(texte, {
                        RETURN_DOM_FRAGMENT: true,
                        ALLOWED_TAGS: [
                          "p",
                          "br",
                          "div",
                          "strong",
                          "b",
                          "em",
                          "i",
                          "ul",
                          "ol",
                          "li",
                          "blockquote",
                          "a",
                          "u",
                          "s",
                        ],
                        ALLOWED_ATTR: ["href", "rel"],
                        ALLOW_DATA_ATTR: false,
                      }) ?? "",
                    )
                  }
                />
              )}
            </Show>
          }
        >
          <ModifNote {...props} />
        </Show>
      </section>
    </Show>
  );
}

function ModifNote(props: Modification) {
  let html = untrack(() => props.profil.note);
  return (
    <>
      {" "}
      <Editeur
        initial={props.profil.note}
        changer={(valeur, texte) => {
          html = texte.trim() ? valeur : "";
        }}
        libelle={t("personPrivate")}
        focus
      />
      <div class={s.actions}>
        <button
          type="button"
          class={s.valider}
          disabled={props.occupe}
          onClick={() => props.modifier({ note: html })}
        >
          {t("personSaveNote")}
        </button>
        <button type="button" class={s.contour} onClick={props.annuler}>
          {t("cancel")}
        </button>
        <Show when={props.profil.note}>
          <button
            type="button"
            class={s.simple}
            disabled={props.occupe}
            onClick={() => props.modifier({ note: "" })}
          >
            {t("delete")}
          </button>
        </Show>
      </div>
    </>
  );
}
