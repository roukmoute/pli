import { useLocation, useNavigate } from "@solidjs/router";
import { createSignal, onSettled, Show } from "solid-js";
import { Avatar } from "../../components/Avatar";
import { type CleLibelle, t } from "../../i18n";
import type { Courrier } from "../../sync";
import { adresseValide } from "../../sync/adresses";
import { ApiError } from "../../sync/api";
import { type Periode, recyclage } from "../../sync/recyclage";
import layout from "../courrier.module.css";
import { Actions } from "./Actions";
import { type Fiche, type Profil, personnes } from "./api";
import Echanges from "./Echanges";
import { Edition, Note } from "./Edition";
import s from "./fiche.module.css";

function extraire(hash: string) {
  try {
    const adresse = decodeURIComponent(hash.slice(1));
    return adresseValide(adresse) ? adresse : "";
  } catch {
    return "";
  }
}

export default function Page(props: { courrier: Courrier }) {
  const lieu = useLocation<{ nom?: string; fil?: string }>();
  return (
    <main class={layout.defilement}>
      <div class={s.page}>
        <Show
          when={extraire(lieu.hash)}
          keyed
          fallback={<p role="alert">{t("personError")}</p>}
        >
          {(adresse) => (
            <Correspondant
              courrier={props.courrier}
              adresse={adresse}
              nom={lieu.state?.nom}
              fil={lieu.state?.fil}
            />
          )}
        </Show>
      </div>
    </main>
  );
}

interface Coordonnees {
  courrier: Courrier;
  adresse: string;
  nom?: string;
  fil?: string;
}

async function autoriserNotifications() {
  try {
    return (await Notification.requestPermission()) === "granted";
  } catch {
    return false;
  }
}

function gererFiche(props: Coordonnees) {
  const naviguer = useNavigate();
  const api = personnes(props.courrier.compte, props.adresse);
  const [fiche, montrer] = createSignal<Fiche>();
  const [edition, editer] = createSignal<"fiche" | "note">();
  const [occupe, attendre] = createSignal(false);
  const [succes, annoncer] = createSignal<CleLibelle>();
  const [erreur, signaler] = createSignal<CleLibelle>();
  const [version, rafraichir] = createSignal(0);
  const controle = new AbortController();
  let effacer: number | undefined;
  const nom = () =>
    fiche()?.profil.nom || fiche()?.nom || props.nom || props.adresse;
  const active = () => {
    const f = fiche();
    if (!f) throw Error();
    return f;
  };
  const fermer = () => editer(undefined);

  async function charger() {
    signaler(undefined);
    try {
      montrer(await api.ouvrir(controle.signal));
      fermer();
    } catch {
      signaler("personError");
    }
  }
  onSettled(() => {
    void charger();
    return () => {
      controle.abort();
      window.clearTimeout(effacer);
    };
  });

  async function sauver(
    action: () => Promise<Fiche>,
    message: CleLibelle = "personSaved",
    relire = false,
  ) {
    if (occupe()) return;
    attendre(true);
    signaler(undefined);
    annoncer(undefined);
    try {
      const resultat = await action();
      if (controle.signal.aborted) return;
      if (resultat.adresse !== props.adresse) {
        naviguer(
          `/correspondant?boite=${resultat.compte}#${encodeURIComponent(resultat.adresse)}`,
          { replace: true },
        );
        return;
      }
      montrer(resultat);
      fermer();
      if (relire) rafraichir((v) => v + 1);
      if (props.fil) void props.courrier.lectures.actualiserFils([props.fil]);
      annoncer(message);
      window.clearTimeout(effacer);
      effacer = window.setTimeout(() => annoncer(undefined), 3000);
    } catch (e) {
      signaler(
        e instanceof ApiError && e.status === 409
          ? "personChanged"
          : "personSaveError",
      );
    } finally {
      attendre(false);
    }
  }

  const modifier = (delta: Partial<Profil>) =>
    void sauver(
      () => api.enregistrer(active(), delta),
      "personSaved",
      "principal" in delta || "etiquette" in delta,
    );
  async function notifier(actif: boolean) {
    if (actif && !(await autoriserNotifications())) {
      signaler("personPermission");
      return;
    }
    if (!controle.signal.aborted) {
      await sauver(
        () => api.enregistrer(active(), { notifier: actif }),
        actif ? "personNotified" : "personMuted",
      );
    }
  }
  function recycler(jours: Periode | null) {
    void sauver(
      async () => {
        await recyclage.regler("adresse", props.adresse, jours);
        return { ...active(), jours };
      },
      "personSaved",
      true,
    );
  }
  function ecrire() {
    const p = active().profil;
    const r = props.courrier.redactions.ecrireA(
      p.principal,
      p.nom || fiche()?.nom || props.nom || "",
    );
    naviguer(`/ecrire/${r.id}`, {
      state: { retour: location.pathname + location.search + location.hash },
    });
  }

  return {
    api,
    fiche,
    edition,
    editer,
    occupe,
    succes,
    erreur,
    version,
    nom,
    active,
    fermer,
    charger,
    sauver,
    modifier,
    notifier,
    recycler,
    ecrire,
  };
}

function Correspondant(props: Coordonnees) {
  const {
    api,
    fiche,
    edition,
    editer,
    occupe,
    succes,
    erreur,
    version,
    nom,
    active,
    fermer,
    charger,
    sauver,
    modifier,
    notifier,
    recycler,
    ecrire,
  } = gererFiche(props);
  return (
    <>
      <Show when={succes()}>
        {(texte) => (
          <div role="status" class={s.toast}>
            {t(texte())}
          </div>
        )}
      </Show>
      <Show when={erreur()}>
        {(texte) => (
          <div role="alert" class={s.erreur}>
            {t(texte())}
            <Show when={texte() !== "personPermission"}>
              <button
                type="button"
                class={s.contour}
                onClick={() => void charger()}
              >
                {t("personReload")}
              </button>
            </Show>
          </div>
        )}
      </Show>
      <Show
        when={edition() === "fiche"}
        fallback={
          <section class={s.feuille}>
            <button
              class={`${s.contour} ${s.modifier}`}
              type="button"
              disabled={!fiche() || occupe()}
              onClick={() => editer("fiche")}
            >
              {t("personEdit")}
            </button>
            <header class={s.entete}>
              <div class={s.portrait}>
                <Avatar nom={nom()} src={fiche()?.profil.photo || undefined} />
              </div>
              <h1>{nom()}</h1>
              <bdi>{props.adresse}</bdi>
            </header>
            <Show when={fiche()}>
              {(f) => (
                <>
                  <Actions
                    fiche={f()}
                    profil={f().profil}
                    occupe={occupe()}
                    modifier={modifier}
                    annuler={fermer}
                    trier={(d) =>
                      void sauver(
                        () => api.trier(f().decision, d),
                        "personSaved",
                        true,
                      )
                    }
                    alerte={(actif) => void notifier(actif)}
                    recycler={recycler}
                    note={() => editer("note")}
                  />
                  <Note
                    edition={edition() === "note"}
                    profil={f().profil}
                    occupe={occupe()}
                    modifier={modifier}
                    annuler={fermer}
                  />
                </>
              )}
            </Show>
            <Echanges
              api={api}
              nom={nom()}
              profil={fiche()?.profil}
              origine={fiche()?.origine}
              actualisation={version()}
              ecrire={ecrire}
            />
          </section>
        }
      >
        <Edition
          nom={fiche()?.nom || props.nom || ""}
          origine={active().origine}
          profil={active().profil}
          occupe={occupe()}
          modifier={modifier}
          annuler={fermer}
        />
      </Show>
    </>
  );
}
