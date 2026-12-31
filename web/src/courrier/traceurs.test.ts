import { expect, it } from "vitest";
import type { Contenu } from "../sync/lecture";
import { examiner } from "./traceurs";

function lettre(html: string, ...sources: string[]): Contenu {
  return {
    html,
    images: sources.map((url) => ({ type: "distante", url })),
    pieces: [],
  };
}

it.each([
  ["spgo.io/q/fictif", "SparkPost"],
  ["mailtrack.io/trace/mail/essai", "Mailtrack"],
  ["a.b.sparkpostmail.com./q/fictif", "SparkPost"],
  ["email.mailgun.org/o/fictif", "Mailgun"],
  ["u.list-manage.com/track/open.php?u=1", "Mailchimp"],
  ["a.sendgrid.net/wf/open?upn=jeton", "SendGrid"],
  ["t.sidekickopen.com/s3t/fictif", "HubSpot"],
  ["yamm-track.appspot.com/trk.gif", "YAMM"],
  ["awstrack.me/L0/id", "Amazon SES"],
  ["relais.test/OPEN.gif?id=3", ""],
  ["relais.test/suivi/track_open", ""],
  ["relais.test/pixel.png", ""],
  ["mailchimp.com.autre.test/track", ""],
  ["fauxmailchimp.com/open", ""],
])(
  "repère la signature de %s sans consulter son serveur",
  (source, service) => {
    const contenu = lettre('<img src="cid:pli-0">', `https://${source}`);
    const resultat = examiner(contenu);
    expect([...resultat.traceurs]).toEqual([service]);
    expect(resultat.autorisables.size).toBe(0);
    expect(examiner(contenu)).toBe(resultat);
  },
);

it.each([
  '<img width="1" height="1" src="cid:pli-0">',
  '<img width=0 height=0 src="cid:pli-0">',
  '<img height=0 src="cid:pli-0">',
  '<img width=0 src="cid:pli-0">',
  '<img style="max-width:1px!important;height:0.9px;" src="cid:pli-0">',
  '<img style="display: none !important" src="cid:pli-0">',
  '<img style="visibility:hidden" src="cid:pli-0">',
  '<div style="opacity:0.0"><img src="cid:pli-0"></div>',
  '<div hidden><img src="cid:pli-0"></div>',
  '<style>.cache, img.petit { width:1px; height:1px; }</style><img class="grand petit" src="cid:pli-0">',
  '<style>#p { display:none }</style><div id=p><img src="cid:pli-0"></div>',
  '<style>section{max-height:0}</style><section><img src="cid:pli-0"></section>',
  '<style>.masque {visibility:hidden}</style><img class=masque src="cid:pli-0">',
])(
  "bloque une balise dissimulée et les autres références à la même ressource %s",
  (html) => {
    const contenu = lettre(
      `${html}<img src="cid:pli-1"><img src="cid:pli-2">`,
      "https://img.test/x",
      "https://IMG.test/x#doublon",
      "https://img.test/photo",
    );
    expect(examiner(contenu)).toEqual({
      traceurs: new Set([""]),
      autorisables: new Set([2]),
    });
  },
);

it("ignore les liens, images jointes, références absentes, logos et séparateurs visibles", () => {
  const contenu = lettre(
    [
      '<a href="https://mailchimp.com/open">/pixel</a>',
      '<img src="cid:pli-0" width=640 height=1>',
      '<img src="cid:pli-1" width=1 height=33 style="opacity:0.5">',
      '<img src="cid:pli-2" width=1 height=1 style="width: 75px">',
      '<img src="cid:pli-3" hidden><img src="cid:pli-4" hidden>',
      '<img src="cid:pli-5" width=1 height=1><img src="cid:pli-7">',
      '<img src="cid:pli-1-bis" hidden><img src="inconnue" hidden>',
      "<style>.masque {display:none}.fond{background:url(https://a.test/normal.jpg)}</style>",
    ].join(""),
    "https://img.mailchimp.com/logo",
    "http://images.test/a.png?url=/open.gif",
    "https://img.test/image.gif",
    "invalide",
    "ftp://img.test/pixel",
  );
  contenu.images.push(
    { type: "integree", partie: 1 },
    { type: "distante", url: "https://spgo.io/q/fictif" },
  );
  expect(examiner(contenu)).toEqual({
    traceurs: new Set(),
    autorisables: new Set([0, 1, 2]),
  });
});

it("identifie les pixels de fond dans leur règle sans rattacher d’autres images au suivi", () => {
  const contenu = lettre(`
    <style>.a { display:none;background:url("https://inf.test/x") }
    .b { background:url(https://img.sendgrid.net/logo) }
    .c { background:url(https://spgo.io/q/secret) }</style>
    <p style="background:url(https://mailgun.org/o/test)">Lettre</p>
    <p style="background:url(https://[)">Fin</p>
  `);
  expect([...examiner(contenu).traceurs]).toEqual(["", "SparkPost", "Mailgun"]);
});

it("ne charge pas un fond dissimulé réutilisé comme illustration", () => {
  const contenu = lettre(
    '<p style="display:none;background:url(https://fond.test/r#suivi)">Texte</p><img src="cid:pli-0">',
    "https://fond.test/r",
  );
  expect(examiner(contenu)).toEqual({
    traceurs: new Set([""]),
    autorisables: new Set(),
  });
});
