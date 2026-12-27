import { createEffect, createSignal, For, Show, untrack } from "solid-js";
import { Avatar } from "../../components/Avatar";
import { t } from "../../i18n";
import { Icone } from "../../icons/Icone";
import { dates } from "../Ligne";
import type { ApiFiche, Echange, Filtre, Profil } from "./api";
import s from "./fiche.module.css";

export default function Echanges(props: {
  api: ApiFiche;
  nom: string;
  profil?: Profil;
  origine?: string;
  actualisation: number;
  ecrire: () => void;
}) {
  const [filtre, filtrer] = createSignal<Filtre>("tous");
  const [fils, afficher] = createSignal<Echange[]>([]);
  const [erreur, signaler] = createSignal(false);
  const [attente, patienter] = createSignal(true);
  const [suite, paginer] = createSignal(false);
  let requete: AbortController | undefined;
  async function charger(ajout = false) {
    requete?.abort();
    const controle = new AbortController();
    requete = controle;
    const avant = ajout ? fils() : [];
    if (!ajout) afficher([]);
    patienter(true);
    signaler(false);
    try {
      const page = await props.api.echanges(
        filtre(),
        props.profil?.etiquette || "",
        controle.signal,
        avant.at(-1),
      );
      if (controle.signal.aborted) return;
      afficher(avant.concat(page.fils));
      paginer(page.suite);
    } catch {
      if (!controle.signal.aborted) signaler(true);
    } finally {
      if (!controle.signal.aborted) patienter(false);
    }
  }
  createEffect(
    () => [filtre(), props.actualisation] as const,
    ([sens]) => {
      if (sens === "etiquette" && !untrack(() => props.profil?.etiquette))
        filtrer("tous");
      else void untrack(() => charger());
      return () => requete?.abort();
    },
  );
  const associe = (a: string | null) =>
    !!a &&
    [props.origine, props.profil?.principal, props.profil?.autre].includes(a);
  return (
    <section class={s.echanges}>
      <div class={s.ruban}>
        <select
          aria-label={t("personFilter")}
          value={filtre()}
          onChange={(e) => filtrer(e.currentTarget.value as Filtre)}
        >
          <option value="tous">
            {t("personAll")} {props.nom}
          </option>
          <option value="de">
            {t("personReceived")} {props.nom}
          </option>
          <option value="a">
            {t("personSent")} {props.nom}
          </option>
          <Show when={props.profil?.etiquette}>
            <option value="etiquette">
              {t("personLabelled")} {props.profil?.etiquette}
            </option>
          </Show>
        </select>
        <button
          type="button"
          class={s.contour}
          disabled={!props.profil}
          onClick={props.ecrire}
        >
          <span aria-hidden="true">
            <Icone nom="ajouter" libelle={t("compose")} />
          </span>
          {t("compose")}
        </button>
      </div>
      <ul class={s.fils}>
        <For each={fils()} keyed={(f) => f.id}>
          {(f) => {
            const nom = () =>
              associe(f().adresse)
                ? props.nom
                : f().nom || f().adresse || t("unknownSender");
            return (
              <li>
                <a
                  href={`/fil/${encodeURIComponent(f().id)}`}
                  state={JSON.stringify({ retour: "/correspondant" })}
                  data-neuf={f().non_lu}
                >
                  <span class={s.initiales} aria-hidden="true">
                    <Avatar
                      nom={nom()}
                      src={
                        associe(f().adresse)
                          ? props.profil?.photo || undefined
                          : undefined
                      }
                    />
                  </span>
                  <span class={s.resume}>
                    <span>
                      {f().objet || t("noSubject")}
                      <Show when={f().nombre > 1}> ({f().nombre})</Show>
                    </span>
                    <small>
                      {nom()} — {f().extrait}
                    </small>
                  </span>
                  <time datetime={new Date(f().date * 1000).toISOString()}>
                    {dates().format(new Date(f().date * 1000))}
                  </time>
                </a>
              </li>
            );
          }}
        </For>
      </ul>
      <Show when={erreur()}>
        <p role="alert">
          {t("personCannotLoad")}{" "}
          <button
            type="button"
            class={s.contour}
            onClick={() => void charger(!!fils().length)}
          >
            {t("retry")}
          </button>
        </p>
      </Show>
      <Show when={!erreur() && !attente() && !fils().length}>
        <p class={s.vide}>{t("personNone")}</p>
      </Show>
      <Show when={suite() && !erreur()}>
        <button
          type="button"
          class={s.contour}
          disabled={attente()}
          onClick={() => void charger(true)}
        >
          {t("moreThreads")}
        </button>
      </Show>
      <Show when={attente()}>
        <p role="status">{t("listLoading")}</p>
      </Show>
    </section>
  );
}
