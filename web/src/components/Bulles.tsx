import { type JSX, Portal } from "@solidjs/web";
import { createContext, useContext } from "solid-js";

/** Zone des bulles de la page, juste sous la barre du haut. */
export const ZoneBulles = createContext<() => Element | undefined>(
  () => undefined,
);

/**
 * Bulle qui suit un geste, comme chez HEY : elle paraît en haut de l’écran, dans la zone
 * des bulles. Hors de toute zone, elle reste là où elle naît.
 */
export function EnBulle(props: { children: JSX.Element }) {
  const zone = useContext(ZoneBulles)();
  return zone ? <Portal mount={zone}>{props.children}</Portal> : props.children;
}
