/**
 * Échap replie un menu `<details>` ouvert et rend le focus à son résumé. Se
 * branche sur `onKeyDown` du `<details>` ; un menu imbriqué se replie d’abord.
 */
export function replierParEchap(
  e: KeyboardEvent & { currentTarget: HTMLDetailsElement },
) {
  const menu = e.currentTarget;
  if (e.key !== "Escape" || e.defaultPrevented || !menu.open) return;
  e.preventDefault();
  menu.open = false;
  menu.querySelector<HTMLElement>(":scope > summary")?.focus();
}
