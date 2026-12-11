// Le rapport des mesures, tiré du jeu de traces d’exemple, décrit chaque parcours et dit
// le verdict de chaque budget ; le serveur en service annonce son temps de traitement.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const base = process.argv[2];
const racine = fileURLToPath(new URL("../", import.meta.url));
const dossier = mkdtempSync(join(tmpdir(), "pli-rapport-"));
try {
  execFileSync(
    process.execPath,
    [
      join(racine, "e2e/perf/rapport.mjs"),
      join(racine, "bench/traces/perf-exemple"),
      join(dossier, "rapport"),
      join(dossier, "lents"),
    ],
    { stdio: "ignore" },
  );
  const texte = readFileSync(join(dossier, "rapport", "rapport-2026-11-27.md"), "utf8");
  const sections = texte.split("\n### ").slice(1);
  const verdicts = sections.map((s) => /^- Budget : .*$/m.exec(s)?.[0] ?? "");
  const reponse = await fetch(new URL("/api/v1/health", base));
  const annonce = reponse.headers.get("server-timing") ?? "";
  console.log(
    JSON.stringify({
      parcours: sections.filter(
        (s) => /médiane .*, p95 .*, erreurs /.test(s) && /- Conditions : jeu /.test(s),
      ).length,
      atteints: verdicts.filter((v) => v.endsWith("; atteint.")).length,
      manques: verdicts.filter((v) => /; manqué — cause probable : surtout /.test(v)).length,
      sans_budget: verdicts.filter((v) => v.includes("sans budget, mesuré à part")).length,
      separes: sections.filter((s) =>
        s.includes("- Temps du navigateur, du serveur et de l’attente réseau (médianes) :"),
      ).length,
      annonce: /^app;dur=\d+\.\d$/.test(annonce) ? 1 : 0,
    }),
  );
} finally {
  rmSync(dossier, { recursive: true, force: true });
}
