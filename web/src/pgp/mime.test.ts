import { describe, expect, it } from "vitest";
import {
  armureChiffree,
  base64,
  binaire,
  crlf,
  entiteChiffree,
  entiteInterne,
  entiteSignee,
  lire,
  octetsDe,
  partieASigner,
  partiesSignees,
  quotedPrintable,
} from "./mime";

/** Une entité part telle quelle : ASCII 7 bits, CRLF, lignes de 998 octets au plus. */
function transmissible(entite: string) {
  expect(entite).toMatch(/^[\t\r\n\x20-\x7e]*$/);
  expect(entite.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  for (const ligne of entite.split("\r\n"))
    expect(ligne.length).toBeLessThanOrEqual(998);
}

const PLAN = {
  texte: "Bonjour Léa,\nvoici le plan d’été — à 9 h.\n",
  html: "<p>Bonjour <b>Léa</b>, voici le plan d’été.</p>",
  pieces: [
    {
      nom: "plan d’été.pdf",
      type: "application/pdf",
      octets: Uint8Array.from({ length: 300 }, (_, i) => i % 256),
    },
  ],
};

describe("Écrire une entité MIME", () => {
  it("encode le texte en quoted-printable et les pièces en base64, à 76 caractères", () => {
    const qp = quotedPrintable(`${"é".repeat(60)} fin \nsuite=1`);
    transmissible(qp);
    for (const ligne of qp.split("\r\n"))
      expect(ligne.length).toBeLessThanOrEqual(76);
    expect(qp).toContain("fin=20");
    expect(qp.endsWith("suite=3D1")).toBe(true);
    const b64 = base64(PLAN.pieces[0].octets);
    expect(b64.split("\r\n").map((l) => l.length)).toEqual([
      76, 76, 76, 76, 76, 20,
    ]);
    expect(crlf("a\nb\rc\r\nd")).toBe("a\r\nb\r\nc\r\nd");
  });

  it("relit le texte, le HTML et la pièce de l’entité qu’elle écrit", () => {
    const entite = entiteInterne(PLAN);
    transmissible(entite);
    expect(entite).toMatch(/^Content-Type: multipart\/mixed; boundary="pli-/);
    expect(entite).toContain(
      "filename*=UTF-8''plan%20d%E2%80%99%C3%A9t%C3%A9.pdf",
    );
    const relue = lire(entite);
    expect(relue.texte).toBe(PLAN.texte.replace(/\n/g, "\r\n"));
    expect(relue.html).toBe(PLAN.html);
    expect(relue.pieces).toEqual([
      {
        nom: "plan d’été.pdf",
        type: "application/pdf",
        octets: PLAN.pieces[0].octets,
      },
    ]);
    // Sans HTML ni pièce, l’entité n’est qu’un texte.
    const seul = entiteInterne({ texte: "Seul.", html: "", pieces: [] });
    expect(seul.startsWith("Content-Type: text/plain; charset=utf-8")).toBe(
      true,
    );
    expect(lire(seul)).toEqual({ texte: "Seul.", html: "", pieces: [] });
  });

  it("signe la partie exacte et la retrouve octet pour octet", () => {
    const interne = entiteInterne(PLAN);
    const signee = partieASigner(interne);
    expect(interne.endsWith("\r\n")).toBe(true);
    expect(signee.endsWith("\r\n")).toBe(false);
    const signature =
      "-----BEGIN PGP SIGNATURE-----\n\nwsBzsig\n-----END PGP SIGNATURE-----\n";
    const entite = entiteSignee(signee, signature);
    transmissible(entite);
    expect(entite).toMatch(
      /^Content-Type: multipart\/signed; boundary="pli-[0-9a-f]{24}"; micalg="pgp-sha256"; protocol="application\/pgp-signature"\r\n/,
    );
    const parties = partiesSignees(entite);
    expect(parties?.signee).toBe(signee);
    expect(parties?.signature).toBe(crlf(signature.trim()));
    // La lettre signée se lit par sa partie signée.
    expect(lire(entite).html).toBe(PLAN.html);
    expect(partiesSignees(interne)).toBeUndefined();
  });

  it("emballe le message chiffré et l’en ressort", () => {
    const armure =
      "-----BEGIN PGP MESSAGE-----\n\nwcBMA0chiffre\n-----END PGP MESSAGE-----\n";
    const entite = entiteChiffree(armure);
    transmissible(entite);
    expect(entite).toMatch(
      /^Content-Type: multipart\/encrypted; boundary="pli-[0-9a-f]{24}"; protocol="application\/pgp-encrypted"\r\n\r\n--pli-[0-9a-f]{24}\r\nContent-Type: application\/pgp-encrypted\r\n\r\nVersion: 1\r\n/,
    );
    expect(armureChiffree(entite)).toBe(crlf(armure.trim()));
    // Une lettre reçue garde ses en-têtes et peut finir ses lignes par LF seul.
    const recue = `From: bob@recette.test\nSubject: Secret\n${entite.replace(/\r\n/g, "\n")}`;
    expect(armureChiffree(recue)).toBe(armure.trim());
    expect(armureChiffree(entiteInterne(PLAN))).toBeUndefined();
  });

  it("garde chaque octet entre binaire et Latin-1", () => {
    const octets = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(octetsDe(binaire(octets))).toEqual(octets);
  });
});

describe("Nommer une pièce", () => {
  it("donne à une pièce sans nom, ou au nom vide, l’autre nom ou celui par défaut", () => {
    const { pieces } = lire(
      'Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\nContent-Disposition: attachment\r\n\r\nA\r\n--b\r\nContent-Type: text/plain; name="plan.txt"\r\nContent-Disposition: attachment; filename=""\r\n\r\nB\r\n--b--\r\n',
    );
    expect(pieces.map((p) => p.nom)).toEqual(["piece", "plan.txt"]);
  });
});

describe("Bornes de l’encodage et de la lecture", () => {
  it("coupe le quoted-printable après 75 caractères sans casser une séquence =XX", () => {
    const a = (n: number) => "a".repeat(n);
    expect(quotedPrintable(a(75))).toBe(a(75));
    expect(quotedPrintable(a(80))).toBe(`${a(75)}=\r\n${a(5)}`);
    // La coupure recule devant une séquence commencée sur l’une des deux dernières places.
    expect(quotedPrintable(`${a(74)}é`)).toBe(`${a(74)}=\r\n=C3=A9`);
    expect(quotedPrintable(`${a(73)}é`)).toBe(`${a(73)}=\r\n=C3=A9`);
  });

  it("lit une entité sans en-tête, un paramètre collé et un multipart sans frontière", () => {
    // Une ligne vide en tête : pas d’en-tête, tout est corps.
    expect(lire("\r\n\r\nContent-Type: text/html\r\n\r\n<b>x</b>")).toEqual({
      texte: "Content-Type: text/html\r\n\r\n<b>x</b>",
      html: "",
      pieces: [],
    });
    expect(
      partiesSignees(
        'Content-Type: multipart/signed;boundary=b;protocol="application/pgp-signature"\r\n\r\n--b\r\nsignée\r\n--b\r\nContent-Type: application/pgp-signature\r\n\r\nSIG\r\n--b--\r\n',
      ),
    ).toEqual({ signee: "signée", signature: "SIG" });
    // Sans frontière, un multipart se garde comme une pièce.
    const sans = lire("Content-Type: multipart/mixed\r\n\r\ncorps");
    expect(sans.pieces.map((p) => p.type)).toEqual(["multipart/mixed"]);
  });

  it("ne rend rien d’une signée à une seule partie ni d’une chiffrée sans message", () => {
    expect(
      partiesSignees(
        "Content-Type: multipart/signed; boundary=b\r\n\r\n--b\r\nseule\r\n--b--\r\n",
      ),
    ).toBeUndefined();
    expect(
      armureChiffree(
        "Content-Type: multipart/encrypted\r\n\r\n-----BEGIN PGP MESSAGE-----",
      ),
    ).toBeUndefined();
    expect(
      armureChiffree(
        "Content-Type: multipart/encrypted; boundary=b\r\n\r\n--b\r\nVersion: 1\r\n--b--\r\n",
      ),
    ).toBeUndefined();
  });

  it("garde un HTML seul comme HTML, et un second texte comme pièce", () => {
    expect(lire("Content-Type: text/html\r\n\r\n<b>x</b>")).toEqual({
      texte: "",
      html: "<b>x</b>",
      pieces: [],
    });
    const deux = lire(
      "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nun\r\n--b\r\nContent-Type: text/plain\r\n\r\ndeux\r\n--b--\r\n",
    );
    expect([deux.texte, deux.html, deux.pieces.map((p) => p.nom)]).toEqual([
      "un",
      "",
      ["piece"],
    ]);
  });
});
