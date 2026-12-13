/**
 * Entités MIME d’une lettre signée ou chiffrée (RFC 3156), sans OpenPGP. Elles s’écrivent
 * en ASCII 7 bits, lignes finies par CRLF : le serveur les transmet telles quelles, et une
 * signature porte sur ces octets exacts.
 */

/** Pièce d’une lettre, avec ses octets. */
export interface PieceMime {
  nom: string;
  type: string;
  octets: Uint8Array;
}

/** Contenu lisible d’une entité : texte, HTML et pièces. */
export interface Contenu {
  texte: string;
  html: string;
  pieces: PieceMime[];
}

const CRLF = "\r\n";

/** Lignes du texte finies par CRLF. */
export function crlf(texte: string) {
  return texte.replace(/\r\n|\r|\n/g, CRLF);
}

/** Octets d’une chaîne dont chaque caractère est un octet (Latin-1). */
export function octetsDe(binaire: string) {
  return Uint8Array.from(binaire, (c) => c.charCodeAt(0) & 0xff);
}

/** Chaîne d’octets en Latin-1 : chaque octet garde sa valeur, pour une signature exacte. */
export function binaire(octets: Uint8Array) {
  let texte = "";
  for (let i = 0; i < octets.length; i += 0x8000)
    texte += String.fromCharCode(...octets.subarray(i, i + 0x8000));
  return texte;
}

/** Base64 en lignes de 76 caractères. */
export function base64(octets: Uint8Array) {
  const brut = btoa(binaire(octets));
  return (brut.match(/.{1,76}/g) ?? []).join(CRLF);
}

const SURS = /^[\x21-\x3c\x3e-\x7e]$/;

/** Quoted-printable d’un texte UTF-8, lignes de 76 caractères au plus. */
export function quotedPrintable(texte: string) {
  return crlf(texte)
    .split(CRLF)
    .map((ligne) => {
      const octets = new TextEncoder().encode(ligne);
      let code = "";
      for (const [i, octet] of octets.entries()) {
        const c = String.fromCharCode(octet);
        // Une espace en fin de ligne serait retirée en route : elle s’encode.
        const fin = i === octets.length - 1;
        code +=
          SURS.test(c) || (c === " " && !fin)
            ? c
            : `=${octet.toString(16).toUpperCase().padStart(2, "0")}`;
      }
      const morceaux: string[] = [];
      while (code.length > 75) {
        let coupe = 75;
        // Une séquence =XX ne se coupe pas.
        if (code[coupe - 1] === "=") coupe -= 1;
        else if (code[coupe - 2] === "=") coupe -= 2;
        morceaux.push(`${code.slice(0, coupe)}=`);
        code = code.slice(coupe);
      }
      morceaux.push(code);
      return morceaux.join(CRLF);
    })
    .join(CRLF);
}

/** Frontière tirée au hasard, absente de tout contenu encodé. */
export function frontiere() {
  const octets = crypto.getRandomValues(new Uint8Array(12));
  return `pli-${Array.from(octets, (o) => o.toString(16).padStart(2, "0")).join("")}`;
}

/** Valeur d’en-tête sûre : sans fin de ligne ni guillemet. */
const sure = (valeur: string) => valeur.replace(/[\r\n"\\]/g, "_");

/** Nom de fichier encodé selon la RFC 2231, lisible par tous les logiciels. */
function nomFichier(nom: string) {
  return /^[\x20-\x7e]*$/.test(nom)
    ? `filename="${sure(nom)}"`
    : `filename*=UTF-8''${encodeURIComponent(nom)}`;
}

function partieTexte(type: string, texte: string) {
  return [
    `Content-Type: ${type}; charset=utf-8`,
    "Content-Transfer-Encoding: quoted-printable",
    "",
    quotedPrintable(texte),
  ].join(CRLF);
}

function partiePiece(piece: PieceMime) {
  return [
    `Content-Type: ${sure(piece.type) || "application/octet-stream"}`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; ${nomFichier(piece.nom)}`,
    "",
    base64(piece.octets),
  ].join(CRLF);
}

function multipart(type: string, parties: string[], entete = "") {
  const limite = frontiere();
  return [
    `Content-Type: ${type}; boundary="${limite}"${entete}`,
    "",
    ...parties.map((partie) => `--${limite}${CRLF}${partie}`),
    `--${limite}--`,
    "",
  ].join(CRLF);
}

/**
 * Entité de la lettre : son texte, son HTML s’il y en a un, et ses pièces. C’est elle qui
 * se signe ou se chiffre.
 */
export function entiteInterne(contenu: Contenu) {
  const corps = contenu.html
    ? multipart("multipart/alternative", [
        partieTexte("text/plain", contenu.texte),
        partieTexte("text/html", contenu.html),
      ])
    : partieTexte("text/plain", contenu.texte);
  if (!contenu.pieces.length) return corps;
  return multipart("multipart/mixed", [
    corps,
    ...contenu.pieces.map(partiePiece),
  ]);
}

/**
 * Octets exacts de la partie signée : l’entité sans la fin de ligne qui la termine, celle-ci
 * appartenant à la frontière qui suit.
 */
export function partieASigner(interne: string) {
  return interne.endsWith(CRLF) ? interne.slice(0, -CRLF.length) : interne;
}

/** Entité signée : la partie signée telle quelle, puis sa signature détachée en armure. */
export function entiteSignee(signee: string, signature: string) {
  return multipart(
    "multipart/signed",
    [
      signee,
      [
        'Content-Type: application/pgp-signature; name="signature.asc"',
        "Content-Description: OpenPGP digital signature",
        "",
        crlf(signature.trim()),
      ].join(CRLF),
    ],
    '; micalg="pgp-sha256"; protocol="application/pgp-signature"',
  );
}

/** Entité chiffrée : la version du protocole, puis le message chiffré en armure. */
export function entiteChiffree(armure: string) {
  return multipart(
    "multipart/encrypted",
    [
      ["Content-Type: application/pgp-encrypted", "", "Version: 1"].join(CRLF),
      [
        'Content-Type: application/octet-stream; name="encrypted.asc"',
        "",
        crlf(armure.trim()),
      ].join(CRLF),
    ],
    '; protocol="application/pgp-encrypted"',
  );
}

/** En-tête et corps d’une entité, lus dans sa source. */
interface Entite {
  entetes: Map<string, string>;
  corps: string;
}

function couper(source: string): Entite {
  const fin = source.search(/\r?\n\r?\n/);
  const entete = fin < 0 ? source : source.slice(0, fin);
  const corps = fin < 0 ? "" : source.slice(fin).replace(/^\r?\n\r?\n/, "");
  const entetes = new Map<string, string>();
  for (const ligne of entete.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const deux = ligne.indexOf(":");
    if (deux > 0)
      entetes.set(
        ligne.slice(0, deux).trim().toLowerCase(),
        ligne.slice(deux + 1).trim(),
      );
  }
  return { entetes, corps };
}

/** Valeur principale d’un en-tête, puis ses paramètres. */
function parametres(valeur = "") {
  const [principal, ...suite] = valeur.split(";");
  const params = new Map<string, string>();
  for (const morceau of suite) {
    const egal = morceau.indexOf("=");
    if (egal < 0) continue;
    const nom = morceau.slice(0, egal).trim().toLowerCase();
    let brut = morceau.slice(egal + 1).trim();
    if (brut.startsWith('"')) brut = brut.slice(1, brut.lastIndexOf('"'));
    params.set(
      nom.replace(/\*$/, ""),
      nom.endsWith("*")
        ? decodeURIComponent(brut.replace(/^[^']*'[^']*'/, ""))
        : brut,
    );
  }
  return { principal: principal.trim().toLowerCase(), params };
}

/** Parties brutes d’un multipart, octets exacts entre ses frontières. */
function parties(corps: string, limite: string) {
  const separateur = new RegExp(
    `(?:^|\\r?\\n)--${limite.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(--)?[ \\t]*(?:\\r?\\n|$)`,
    "g",
  );
  const trouvees: string[] = [];
  let debut: number | undefined;
  for (const m of corps.matchAll(separateur)) {
    if (debut !== undefined) trouvees.push(corps.slice(debut, m.index));
    if (m[1]) break;
    debut = (m.index ?? 0) + m[0].length;
  }
  return trouvees;
}

/** Signée : la partie signée, octets exacts, et la signature. Sinon rien. */
export function partiesSignees(source: string) {
  const { entetes, corps } = couper(source);
  const { principal, params } = parametres(entetes.get("content-type"));
  const limite = params.get("boundary");
  if (principal !== "multipart/signed" || !limite) return undefined;
  const [signee, signature] = parties(corps, limite);
  if (signee === undefined || signature === undefined) return undefined;
  return { signee, signature: couper(signature).corps };
}

/** Chiffrée : le message en armure. Sinon rien. */
export function armureChiffree(source: string) {
  const { entetes, corps } = couper(source);
  const { principal, params } = parametres(entetes.get("content-type"));
  const limite = params.get("boundary");
  if (principal !== "multipart/encrypted" || !limite) return undefined;
  const chiffree = parties(corps, limite)
    .map(couper)
    .find((p) => p.corps.includes("-----BEGIN PGP MESSAGE-----"));
  return chiffree?.corps;
}

function decoder(partie: Entite) {
  const encodage = (
    partie.entetes.get("content-transfer-encoding") ?? ""
  ).toLowerCase();
  if (encodage === "base64")
    return octetsDe(atob(partie.corps.replace(/[^A-Za-z0-9+/=]/g, "")));
  if (encodage === "quoted-printable")
    return octetsDe(
      partie.corps
        .replace(/=\r?\n/g, "")
        .replace(/=([0-9A-Fa-f]{2})/g, (_, h) =>
          String.fromCharCode(Number.parseInt(h, 16)),
        ),
    );
  return octetsDe(partie.corps);
}

function texteDe(octets: Uint8Array, charset = "utf-8") {
  try {
    return new TextDecoder(charset).decode(octets);
  } catch {
    return new TextDecoder("utf-8").decode(octets);
  }
}

/**
 * Contenu d’une entité déchiffrée : le premier texte et le premier HTML, et les pièces.
 * Une entité signée à l’intérieur se lit par sa partie signée.
 */
export function lire(
  source: string,
  contenu: Contenu = { texte: "", html: "", pieces: [] },
) {
  const partie = couper(source);
  const { principal, params } = parametres(
    partie.entetes.get("content-type") || "text/plain",
  );
  const disposition = parametres(partie.entetes.get("content-disposition"));
  const limite = params.get("boundary");
  if (principal.startsWith("multipart/") && limite) {
    const enfants = parties(partie.corps, limite);
    const lues =
      principal === "multipart/signed" ? enfants.slice(0, 1) : enfants;
    for (const enfant of lues) lire(enfant, contenu);
    return contenu;
  }
  // Un nom vide vaut un nom absent : la pièce prend l’autre nom, ou celui par défaut.
  const nom = disposition.params.get("filename") || params.get("name");
  const piece = disposition.principal === "attachment" || nom !== undefined;
  const octets = decoder(partie);
  if (!piece && principal === "text/plain" && !contenu.texte)
    contenu.texte = texteDe(octets, params.get("charset"));
  else if (!piece && principal === "text/html" && !contenu.html)
    contenu.html = texteDe(octets, params.get("charset"));
  else if (principal !== "application/pgp-signature")
    contenu.pieces.push({ nom: nom || "piece", type: principal, octets });
  return contenu;
}
