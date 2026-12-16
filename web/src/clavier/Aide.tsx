import { For } from "solid-js";
import { Dialogue } from "../courrier/Archives";
import { type CleLibelle, t } from "../i18n";
import styles from "./clavier.module.css";
import { type Lieu, RACCOURCIS } from "./raccourcis";

/** Une ligne de l’aide : les touches, chacune une suite de pressions, puis le geste. */
interface Ligne {
  touches: readonly (readonly string[])[];
  libelle: CleLibelle;
}

const NOMS: Partial<Record<string, CleLibelle>> = {
  arrowdown: "keyDown",
  arrowup: "keyUp",
  escape: "keyEscape",
  enter: "keyEnter",
  shift: "keyShift",
  clic: "keyClick",
  delete: "keyDelete",
};

/** Nom d’une touche tel que le clavier l’imprime. */
export function nomTouche(touche: string) {
  const nom = NOMS[touche];
  if (nom) return t(nom);
  return touche.length === 1 ? touche.toUpperCase() : touche;
}

const CTRL = ["Ctrl", "Cmd"] as const;

/** Suites de pressions d’un raccourci : `mod+` vaut Ctrl ou Cmd, `shift+` la touche Maj. */
export function pressions(touche: string): string[][] {
  const [modificateur, cle] = touche.split("+");
  if (cle === undefined) return [[touche]];
  return modificateur === "mod"
    ? CTRL.map((m) => [m, cle])
    : [[modificateur, cle]];
}

/** Raccourcis déclarés pour un lieu, puis gestes que l’écran ou le navigateur traite. */
function lignes(lieu: Lieu, autres: readonly Ligne[] = []): Ligne[] {
  return [
    ...Object.values(RACCOURCIS)
      .filter((r) => r.lieu === lieu)
      .map((r) => ({
        touches: r.touches.flatMap(pressions),
        libelle: r.libelle,
      })),
    ...autres,
  ];
}

export const GROUPES: readonly { titre: CleLibelle; lignes: Ligne[] }[] = [
  { titre: "shortcutsEverywhere", lignes: lignes("partout") },
  {
    titre: "shortcutsList",
    lignes: lignes("liste", [
      { touches: [["enter"]], libelle: "shortcutOpen" },
      { touches: [["shift", "clic"]], libelle: "shortcutSelectRange" },
      { touches: CTRL.map((m) => [m, "clic"]), libelle: "shortcutToggleRow" },
    ]),
  },
  { titre: "shortcutsThread", lignes: lignes("fil") },
  {
    titre: "shortcutsCompose",
    lignes: [
      { touches: CTRL.map((m) => [m, "s"]), libelle: "shortcutSave" },
      { touches: CTRL.map((m) => [m, "enter"]), libelle: "shortcutSend" },
    ],
  },
  {
    titre: "shortcutsOverlay",
    lignes: [{ touches: [["escape"]], libelle: "shortcutClose" }],
  },
];

// L’aide est fixe : de simples listes suffisent à l’écrire.
function Touches(props: { touches: Ligne["touches"] }) {
  return props.touches.map((suite, rang) => (
    <>
      {rang > 0 && ` ${t("shortcutOr")} `}
      {suite.map((touche, place) => (
        <>
          {place > 0 && " + "}
          <kbd>{nomTouche(touche)}</kbd>
        </>
      ))}
    </>
  ));
}

/** Aide des raccourcis, ouverte par « ? ». Échap la ferme et rend le focus. */
export function AideClavier(props: { fermer: () => void }) {
  return (
    <Dialogue
      titre={t("shortcutsTitle")}
      renoncer={props.fermer}
      fermeture={t("closeDialog")}
    >
      <div class={styles.aide}>
        <For each={GROUPES}>
          {(groupe) => (
            <section>
              <h3>{t(groupe.titre)}</h3>
              <dl>
                <For each={groupe.lignes}>
                  {(ligne) => (
                    <div>
                      <dt>
                        <Touches touches={ligne.touches} />
                      </dt>
                      <dd>{t(ligne.libelle)}</dd>
                    </div>
                  )}
                </For>
              </dl>
            </section>
          )}
        </For>
      </div>
    </Dialogue>
  );
}
