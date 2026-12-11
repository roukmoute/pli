/** Ce que le suivi de l’écran visible lit de la fenêtre. */
export interface FenetreVisible {
  innerHeight: number;
  visualViewport: Pick<
    VisualViewport,
    | "height"
    | "offsetTop"
    | "scale"
    | "addEventListener"
    | "removeEventListener"
  > | null;
  document: {
    documentElement: {
      style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty">;
    };
  };
}

/**
 * Suit la partie visible de l’écran : `--hauteur-visible` borne la page, `--clavier`
 * donne la hauteur que le clavier virtuel cache en bas. Un zoom au pincement ne réduit
 * pas la page. Rend la fonction qui arrête le suivi.
 */
export function suivreEcranVisible(
  fenetre: FenetreVisible = window,
): () => void {
  const vue = fenetre.visualViewport;
  if (!vue) return () => undefined;
  const style = fenetre.document.documentElement.style;
  const oublier = () => {
    style.removeProperty("--hauteur-visible");
    style.removeProperty("--clavier");
  };
  const mesurer = () => {
    if (vue.scale > 1) return oublier();
    style.setProperty("--hauteur-visible", `${vue.height}px`);
    const cache = fenetre.innerHeight - vue.height - vue.offsetTop;
    style.setProperty("--clavier", `${Math.max(0, cache)}px`);
  };
  mesurer();
  vue.addEventListener("resize", mesurer);
  vue.addEventListener("scroll", mesurer);
  return () => {
    vue.removeEventListener("resize", mesurer);
    vue.removeEventListener("scroll", mesurer);
    oublier();
  };
}
