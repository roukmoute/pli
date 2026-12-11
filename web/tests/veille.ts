// jsdom n’observe aucune intersection : le test dit quand un élément approche de l’écran.
const veilles = new Set<Veille>();

export class Veille {
  cibles: Element[] = [];
  constructor(readonly prevenir: IntersectionObserverCallback) {
    veilles.add(this);
  }
  observe(cible: Element) {
    this.cibles.push(cible);
  }
  disconnect() {
    veilles.delete(this);
  }
}

/** Prévient chaque veille qui observe un élément de cette zone. */
export function croiser(zone: HTMLElement, visible: boolean) {
  for (const veille of [...veilles]) {
    const cibles = veille.cibles.filter((cible) => zone.contains(cible));
    if (cibles.length)
      veille.prevenir(
        cibles.map(
          (target) =>
            ({ target, isIntersecting: visible }) as IntersectionObserverEntry,
        ),
        veille as unknown as IntersectionObserver,
      );
  }
}

export function oublierVeilles() {
  veilles.clear();
}
