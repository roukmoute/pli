import styles from "./assistant.module.css";

export function Logo() {
  return (
    <div class={styles.logo}>
      <svg
        aria-hidden="true"
        viewBox="0 0 42 36"
        stroke="currentColor"
        stroke-width="3"
        stroke-linecap="round"
        stroke-linejoin="round"
        fill="none"
      >
        <rect x="4" y="6" width="34" height="24" rx="4" />
        <path d="M6 9 21 21 36 9M6 28l10-10m20 10L26 18" />
      </svg>
      Pli
    </div>
  );
}
