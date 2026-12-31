import type { Contenu } from "../sync/lecture";

// Un domaine identifie un prestataire, pas une preuve de suivi. Par exemple,
// une lettre peut contenir à la fois un logo et un pixel servis par Mailchimp.
const services = new Map<string, string>();
for (const [service, domaines] of [
  ["SparkPost", "sparkpostmail.com sparkpost.com spgo.io spmailtechnolo.com"],
  ["Superhuman", "superhuman.com superhuman.co"],
  ["Salesforce", "salesforce.com exacttarget.com pardot.com"],
  ["Mailgun", "mailgun.org mailgun.net mailgun.com"],
  ["Intercom", "intercom.io intercom-mail.com intercom.com"],
  [
    "HubSpot",
    "hubspot.com hubspotemail.net sidekickopen.com hubspotlinks.com hs-track.com",
  ],
  ["Campaign Monitor", "createsend.com cmail19.com cmail20.com"],
  ["Mailchimp", "mailchimp.com list-manage.com mailchi.mp"],
  ["Gem", "gem.com"],
  ["GetNotify", "getnotify.com"],
  ["Mailspring", "getmailspring.com mailspring.com"],
  ["Mandrill", "mandrillapp.com"],
  ["Mailjet", "mailjet.com mj.am mjt.lu"],
  ["Kit", "convertkit.com ck.page kit.com"],
  ["YAMM", "yamm.com yamm-track.appspot.com"],
  ["NetHunt", "nethunt.com"],
  ["Yesware", "yesware.com yescirrus.com"],
  ["Cirrus Insight", "cirrusinsight.com"],
  ["Polymail", "polymail.io"],
  ["Mailtrack", "mailtrack.io mailsuite.com"],
  ["Streak", "streak.com streakcdn.com"],
  ["Boomerang", "boomeranggmail.com boomerangapp.com"],
  ["GetResponse", "getresponse.com getresponse-mail.com"],
  ["ContactMonkey", "contactmonkey.com"],
  ["BuzzStream", "buzzstream.com"],
  ["Close", "close.io close.com"],
  ["AWeber", "aweber.com aweber.net"],
  ["TinyLetter", "tinyletter.com"],
  ["Constant Contact", "constantcontact.com constantcontact.net ccsend.com"],
  ["FreshMail", "freshmail.com freshmail.pl"],
  ["ActiveCampaign", "activecampaign.com acems1.com"],
  ["Return Path", "returnpath.net returnpath.com"],
  ["Marketo", "marketo.com mktoresp.com mktoweb.com"],
  ["SendGrid", "sendgrid.net sendgrid.com"],
  ["Zendesk Sell", "getbase.com zendesk.com"],
  ["Sendy", "sendy.co"],
  ["Litmus", "litmus.com litmuscdn.com emltrk.com"],
  ["Klaviyo", "klaviyo.com klclick.com"],
  ["Emarsys", "emarsys.net emarsys.com"],
  ["Bananatag", "bananatag.com"],
  ["Critical Impact", "criticalimpact.com"],
  ["GrowthDot", "growthdot.com"],
  ["iContact", "icontact.com icpbounce.com"],
  ["Mixmax", "mixmax.com"],
  ["Mixpanel", "mixpanel.com"],
  ["Outreach", "outreach.io"],
  ["phpList", "phplist.com"],
  ["Postmark", "pstmrk.it postmarkapp.com"],
  ["Sailthru", "sailthru.com sailthru.email"],
  ["Thunderhead", "thunderhead.com"],
  ["Amazon SES", "awstrack.me"],
  ["Brevo", "sendinblue.com brevo.com"],
  ["Customer.io", "customer.io customeriomail.com"],
  ["Resend", "resend.dev resend.com"],
]) {
  for (const domaine of domaines.split(" ")) services.set(domaine, service);
}

function prestataire(hote: string) {
  const mots = hote.replace(/\.$/, "").split(".");
  return (
    services.get(mots.slice(-3).join(".")) ||
    services.get(mots.slice(-2).join("."))
  );
}

// Signatures de suivi d'ouverture. Une occurrence dans une chaîne de requête,
// un lien ou le texte courant ne suffit jamais à déclencher le bandeau.
const balise =
  /\/(?:open(?:s|ed)?|track(?:ing)?(?:[-_]?open)?|pixel|beacon|readreceipt|open[-_]?track(?:ing)?|(?:open|tracking)[-_]?pixel|1x1)(?:\.(?:gif|png|jpg|aspx?|php|svg))?(?:\/|$)/i;
const specifique =
  /\/(?:o|q|t|e|l0|trk|trackemailopen|openlog|logopen|track-read|email_open|open\.do|sfdcemailtracking|trk\.gif|trace\/mail)(?:\/|$)|^\/mpss\//i;

function espion(url: URL, masque: boolean) {
  const service = prestataire(url.hostname);
  const chemin = url.pathname;
  if (
    masque ||
    balise.test(chemin) ||
    (service && specifique.test(chemin)) ||
    /(?:^|\.)sidekickopen\.com$/i.test(url.hostname)
  ) {
    return service || "";
  }
}

const invisible =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?%?|(?:max-)?(?:width|height)\s*:\s*0(?:px|%)?|mso-hide\s*:\s*all)\s*(?:!important\s*)?(?:;|$)/i;
const petit = /^\s*(?:0*1(?:\.0+)?|0+(?:\.\d+)?)\s*(?:px)?\s*$/i;

function dimension(element: Element, style: string, axe: "width" | "height") {
  const valeur = new RegExp(
    String.raw`(?:^|;)\s*(?:max-)?${axe}\s*:\s*([^;!]+)`,
    "i",
  ).exec(style);
  return valeur ? valeur[1] : element.getAttribute(axe);
}

// Seulement les sélecteurs simples, sans exécuter une feuille de l’expéditeur.
function regles(racine: DocumentFragment) {
  const styles = new Map<string, string>();
  for (const feuille of racine.querySelectorAll("style")) {
    for (const bloc of feuille.textContent.split("}")) {
      const [liste, style] = bloc.split("{");
      if (!style) continue;
      for (const nom of liste.split(",")) styles.set(nom.trim(), style);
    }
  }
  return styles;
}

function cachee(image: Element, styles: Map<string, string>) {
  if (image.closest("[hidden]")) return true;
  for (let e: Element | null = image; e; e = e.parentElement) {
    const tag = e.localName;
    const noms = [
      tag,
      `#${e.id}`,
      ...Array.from(e.classList).flatMap((c) => [`.${c}`, `${tag}.${c}`]),
    ];
    const style = [
      e.getAttribute("style"),
      ...noms.map((n) => styles.get(n)),
    ].join(";");
    if (invisible.test(style)) return true;
    if (e !== image) continue;
    const largeur = dimension(e, style, "width");
    const hauteur = dimension(e, style, "height");
    if (largeur === "0" || hauteur === "0") return true;
    if (petit.test(String(largeur)) && petit.test(String(hauteur))) return true;
  }
  return false;
}

export function indice(image: HTMLImageElement) {
  const ref = /^cid:pli-(\d+)$/.exec(image.src);
  return ref ? Number(ref[1]) : -1;
}

interface Protection {
  // Un nom vide désigne un pixel dont le prestataire est inconnu.
  traceurs: Set<string>;
  autorisables: Set<number>;
}

const analyses = new WeakMap<Contenu, Protection>();

function fonds(racine: DocumentFragment) {
  const bloquees = new Map<string, string>();
  for (const element of racine.querySelectorAll("style,[style]")) {
    const css =
      element.localName === "style"
        ? element.textContent
        : element.getAttribute("style") || "";
    for (const bloc of css.split("}")) {
      const style = bloc.slice(bloc.lastIndexOf("{") + 1);
      for (const [, source] of style.matchAll(
        /url\(\s*["']?(https?:\/\/[^"'\s)]+)/gi,
      )) {
        const url = URL.parse(source);
        if (!url) continue;
        const service = espion(url, invisible.test(style));
        url.hash = "";
        if (service !== undefined) bloquees.set(url.href, service);
      }
    }
  }
  return bloquees;
}

export function examiner(contenu: Contenu) {
  const connue = analyses.get(contenu);
  if (connue) return connue;
  const modele = document.createElement("template");
  modele.innerHTML = contenu.html;
  const styles = regles(modele.content);
  const visibles = new Map<number, string>();
  const bloquees = fonds(modele.content);
  const images = modele.content.querySelectorAll<HTMLImageElement>("img[src]");
  for (const image of images) {
    const numero = indice(image);
    const ref = contenu.images[numero];
    if (ref?.type !== "distante") continue;
    const copie = URL.parse(ref.url);
    if (!copie || !/^https?:$/.test(copie.protocol)) continue;
    copie.hash = "";
    const service = espion(copie, cachee(image, styles));
    if (service !== undefined) {
      bloquees.set(copie.href, service);
    } else visibles.set(numero, copie.href);
  }
  // Ne jamais réactiver une URL déjà bloquée par une autre balise.
  const autorisables = new Set<number>();
  for (const [numero, url] of visibles)
    if (!bloquees.has(url)) autorisables.add(numero);
  const protection = { traceurs: new Set(bloquees.values()), autorisables };
  analyses.set(contenu, protection);
  return protection;
}
