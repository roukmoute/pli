import { For } from "solid-js";
import styles from "./assistant.module.css";
import { texte } from "./textes";

// Trois gestes au trait. Le rond accompagne la question en cours.
const gestes = [
  "M18 77 C19 63 12 51 9 44 C6 35 13 32 17 38 L24 50 M13 34 C12 26 18 24 22 29 L29 40 C32 47 26 51 21 46 M20 26 C21 21 27 21 30 27 L36 39 C38 44 31 48 28 42 M29 25 C30 17 34 3 39 4 C46 6 40 27 39 36 M39 49 C32 49 25 42 27 38 C29 33 37 37 43 41 C51 46 48 53 44 61 C42 66 44 71 45 76 M37 50 Q32 54 34 60",
  "M18 77 C18 64 12 53 9 46 C6 39 11 34 16 39 L23 49 M13 36 C12 30 18 27 22 33 L28 43 C32 49 26 52 22 47 M21 31 C21 25 27 25 30 31 L36 42 C39 48 32 51 29 45 M27 27 C28 17 30 4 35 4 C41 4 38 25 37 31 C42 21 49 7 54 10 C60 14 48 32 43 41 M40 53 C34 52 26 46 28 41 C31 35 43 41 47 46 C54 54 44 61 44 68 L45 77 M38 53 Q34 55 35 61",
  "M18 77 C19 66 14 57 10 47 C6 38 13 35 17 41 L23 49 M16 40 C14 31 21 30 24 35 L30 44 C34 50 26 53 23 48 M22 33 C18 17 20 9 24 10 C29 10 29 27 31 32 C32 18 33 4 39 4 C45 5 40 22 40 31 C46 17 50 12 54 14 C59 18 48 35 45 44 M40 54 C32 54 25 46 28 42 C31 36 42 41 47 46 C53 52 46 61 45 66 L46 77 M39 54 Q34 57 35 62",
];

export default function Etapes(props: { active: number }) {
  return (
    <div class={styles.etapes}>
      <span class={styles.sr}>
        {texte().etape} {props.active} / 3
      </span>
      <For each={gestes}>
        {(d, i) => (
          <span
            aria-hidden="true"
            data-actif={props.active === i() + 1 ? "true" : "false"}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 64 82"
              fill="none"
              stroke="currentColor"
              stroke-width="2.35"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d={d} />
            </svg>
          </span>
        )}
      </For>
    </div>
  );
}
