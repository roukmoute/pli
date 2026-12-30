import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import styles from "./courrier.module.css";

export function InvitationTri(props: { nombre?: number }) {
  return (
    <>
      <span class={styles.pouces} aria-hidden="true">
        <Icone nom="oui" libelle={t("screenYes")} />
        <Icone nom="non" libelle={t("screenNo")} />
      </span>
      {t("screener")}{" "}
      {props.nombre === undefined ? null : <strong>{props.nombre}</strong>}
    </>
  );
}
