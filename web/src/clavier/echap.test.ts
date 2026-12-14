import { afterEach, expect, it } from "vitest";
import { replierParEchap } from "./echap";

function menu(html: string) {
  document.body.innerHTML = html;
  for (const details of document.querySelectorAll("details"))
    details.addEventListener("keydown", (e) =>
      replierParEchap(
        e as KeyboardEvent & { currentTarget: HTMLDetailsElement },
      ),
    );
}
const echap = (cible: Element, key = "Escape") =>
  cible.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );

afterEach(() => {
  document.body.innerHTML = "";
});

it("replie le menu ouvert et rend le focus à son résumé", () => {
  menu(
    '<details open id="m"><summary>Écrire</summary><button>alice@recette.test</button></details>',
  );
  const details = document.getElementById("m") as HTMLDetailsElement;
  const choix = document.querySelector("button") as HTMLButtonElement;
  choix.focus();
  expect(echap(choix)).toBe(false);
  expect(details.open).toBe(false);
  expect(document.activeElement).toBe(document.querySelector("summary"));
});

it("laisse passer une autre touche, un menu fermé ou une touche déjà traitée", () => {
  menu(
    '<details id="m"><summary>Écrire</summary><button>alice@recette.test</button></details>',
  );
  const details = document.getElementById("m") as HTMLDetailsElement;
  const resume = document.querySelector("summary") as HTMLElement;
  expect(echap(resume)).toBe(true);
  details.open = true;
  expect(echap(resume, "Enter")).toBe(true);
  expect(details.open).toBe(true);
  resume.addEventListener("keydown", (e) => e.preventDefault());
  echap(resume);
  expect(details.open).toBe(true);
});

it("replie d’abord le menu imbriqué, puis celui qui le contient", () => {
  menu(
    '<details open id="a"><summary>A</summary><details open id="b"><summary>B</summary><button>Choix</button></details></details>',
  );
  const a = document.getElementById("a") as HTMLDetailsElement;
  const b = document.getElementById("b") as HTMLDetailsElement;
  const choix = document.querySelector("button") as HTMLButtonElement;
  echap(choix);
  expect([a.open, b.open]).toEqual([true, false]);
  expect(document.activeElement?.textContent).toBe("B");
  echap(document.activeElement as Element);
  expect(a.open).toBe(false);
  expect(document.activeElement?.textContent).toBe("A");
});

it("replie aussi un menu sans résumé, sans chercher où rendre le focus", () => {
  document.body.innerHTML =
    '<details open id="m"><button>alice@recette.test</button></details>';
  const details = document.getElementById("m") as HTMLDetailsElement;
  // Appel direct : une erreur remonte jusqu’au test.
  const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  Object.defineProperty(e, "currentTarget", { value: details });
  replierParEchap(e as KeyboardEvent & { currentTarget: HTMLDetailsElement });
  expect(details.open).toBe(false);
  expect(e.defaultPrevented).toBe(true);
});
