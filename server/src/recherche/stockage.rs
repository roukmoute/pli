use rusqlite::{Connection, OptionalExtension, Row, named_params};
use serde::Serialize;

use super::{Demande, Filtres, en_ligne::EnLigne};

// Dossiers d’un périmètre de dossiers (`:mode`) : le dossier `:dossier` seul, avec ses
// sous-dossiers (chemins qui prolongent le sien par son séparateur), ou tous ceux du
// compte. Une vue n’en a aucun.
const DOSSIERS: &str = "dossiers AS (
    SELECT f.id FROM folders f WHERE f.account_id=:compte AND (:mode='tout' OR f.id=:dossier
        OR (:mode='arbre' AND EXISTS(SELECT 1 FROM folders r
            WHERE r.account_id=:compte AND r.id=:dossier AND r.delimiter<>''
              AND substr(f.remote_path,1,length(r.remote_path)+length(r.delimiter))
                  =r.remote_path||r.delimiter)))
)";

// Lettre `m` du compte qui remplit les filtres sans mots : dossiers du périmètre, dates de
// réception, présence d’une pièce.
const FILTRES: &str = "m.account_id=:compte
    AND (:mode IS NULL OR m.folder_id IN (SELECT id FROM dossiers))
    AND (:depuis IS NULL OR m.received_at>=:depuis) AND (:avant IS NULL OR m.received_at<:avant)
    AND (NOT :pieces OR m.has_attachments)";

// Lettre `m` dont l’index n’a pas le texte : son rendu à jour manque.
const SANS_TEXTE: &str = "NOT EXISTS(SELECT 1 FROM message_bodies b
    WHERE (b.account_id,b.folder_id,b.uidvalidity,b.uid)=(m.account_id,m.folder_id,m.uidvalidity,m.uid)
      AND b.render_version=:version)";

// Candidates : les lettres que l’index trouve, puis celles que la messagerie a trouvées
// (`:en_ligne`, liste de [dossier, génération, UID]) parmi les lettres sans texte indexé.
// L’index est lu en premier : seules ses lettres passent ensuite par le routage du tri.
const CANDIDATES: &str = "candidates AS MATERIALIZED (
    SELECT m.folder_id,m.uidvalidity,m.uid FROM message_search s
    CROSS JOIN messages m ON m.rowid=s.rowid
    WHERE message_search MATCH :expression AND {FILTRES}
      AND (NOT :verifier_exclusions OR NOT {SANS_TEXTE})
    UNION
    SELECT m.folder_id,m.uidvalidity,m.uid FROM json_each(:en_ligne) e
    CROSS JOIN messages m ON (m.account_id,m.folder_id,m.uidvalidity,m.uid)
        =(:compte,e.value->>0,e.value->>1,e.value->>2)
    WHERE {FILTRES} AND {SANS_TEXTE}
)";

// Une candidate appartient au périmètre comme à la liste de même nom (`list_members`) ; un
// périmètre de dossiers garde les lettres de ses dossiers, hors tri.
const RETENUES: &str = "retenues AS (
    SELECT r.thread_id,r.received_at,r.folder_id,r.uidvalidity,r.uid,r.flags,
           CASE WHEN r.screening_state IN ('en_attente','refuse') THEN r.screening_state END AS tri
    FROM candidates t
    CROSS JOIN routed_messages r
      ON (r.account_id,r.folder_id,r.uidvalidity,r.uid)=(:compte,t.folder_id,t.uidvalidity,t.uid)
    CROSS JOIN folders f ON f.id=r.folder_id
    WHERE CASE
            WHEN :perimetre IN ('reception','flux','justificatifs') THEN r.destination=:perimetre
            WHEN :perimetre='tri' OR (f.role IS 'inbox' AND r.destination IS NULL) THEN 0
            WHEN :perimetre='favoris' THEN f.role IS NOT 'trash' AND f.role IS NOT 'junk'
                 AND EXISTS(SELECT 1 FROM json_each(r.flags) WHERE lower(value)='\\flagged')
            WHEN :perimetre IN ('repondre_plus_tard','de_cote') THEN EXISTS(SELECT 1 FROM thread_marks k
                 WHERE (k.account_id,k.thread_id,k.mark)=(:compte,r.thread_id,:perimetre))
            ELSE r.folder_id IN (SELECT id FROM dossiers)
          END
       OR ((:tri OR :perimetre='tri') AND r.screening_state IN ('en_attente','refuse'))
)";

// Les mêmes filtres et le même routage que pour une page, sans extraits ni pagination.
const SELECTION: &str = "WITH {DOSSIERS}, {CANDIDATES}, {RETENUES}
    SELECT DISTINCT thread_id FROM retenues";

type Selection = Vec<String>;

// Même fenêtre de texte avant et après l’ouverture de la lettre, sans balisage HTML.
const EXTRAIT: &str = "substr(snippet(message_search,4,'','','…',14),1,400)";

impl Demande {
    /// Après le préchargement, ne relit que la ligne trouvée, sans relancer la recherche IMAP.
    pub(crate) fn passage(
        &self,
        db: &Connection,
        cle: crate::lecture::Cle,
    ) -> rusqlite::Result<Option<String>> {
        db.prepare_cached(&format!(
            "SELECT {EXTRAIT} FROM message_search WHERE message_search MATCH ?1
             AND rowid=(SELECT rowid FROM messages
                WHERE (account_id,folder_id,uidvalidity,uid)=(?2,?3,?4,?5))"
        ))?
        .query_row(
            rusqlite::params![
                self.expression,
                self.compte,
                cle.dossier,
                cle.generation,
                cle.uid
            ],
            |r| r.get(0),
        )
        .optional()
    }
}

// `:date` et `:fil` : fil après lequel reprend la page ; `:limite` : taille plus un.
const RESULTATS: &str = "WITH {DOSSIERS}, {CANDIDATES}, {RETENUES}, classees AS (
    SELECT *,count(*) OVER fil AS trouvees,
           row_number() OVER (fil ORDER BY received_at DESC,folder_id DESC,uidvalidity DESC,uid DESC) AS rang
    FROM retenues WINDOW fil AS (PARTITION BY thread_id)
), page AS MATERIALIZED (
    SELECT * FROM classees c
    WHERE c.rang=1 AND (:date IS NULL OR (c.received_at,c.thread_id)<(:date,:fil))
    ORDER BY c.received_at DESC,c.thread_id DESC LIMIT :limite
)
SELECT c.thread_id,c.folder_id||'-'||c.uidvalidity||'-'||c.uid,m.subject,m.sender_name,
       m.sender_address,m.snippet,c.received_at,
       NOT EXISTS(SELECT 1 FROM json_each(c.flags) WHERE lower(value)='\\seen'),c.trouvees,c.tri,
       c.folder_id,
       (SELECT {EXTRAIT} FROM message_search
        WHERE rowid=m.rowid AND message_search MATCH :expression)
FROM page c CROSS JOIN messages m
  ON (m.account_id,m.folder_id,m.uidvalidity,m.uid)=(:compte,c.folder_id,c.uidvalidity,c.uid)
ORDER BY c.received_at DESC,c.thread_id DESC";

// Lettres du périmètre dont le texte est indexé : seul un rendu à jour (`:version`) l’a versé.
const TEXTES: &str = "WITH {DOSSIERS}, candidates AS (
    SELECT m.folder_id,m.uidvalidity,m.uid FROM message_bodies m
    WHERE m.account_id=:compte AND m.render_version=:version
      AND (:mode IS NULL OR m.folder_id IN (SELECT id FROM dossiers))
), {RETENUES}
SELECT count(*) FROM retenues";

// Lettres du périmètre, comptées par les listes (celles de chaque dossier pour un
// périmètre de dossiers), ou par le routage pour le tri.
const LETTRES: &str = "WITH {DOSSIERS} SELECT CASE
    WHEN :perimetre='tri' THEN (SELECT count(*) FROM routed_messages
        WHERE account_id=:compte AND screening_state IN ('en_attente','refuse'))
    WHEN :mode IS NULL THEN (SELECT coalesce(sum(message_count),0) FROM list_threads
        WHERE account_id=:compte AND scope=:perimetre)
    ELSE (SELECT coalesce(sum(message_count),0) FROM list_threads
        WHERE account_id=:compte AND scope IN (SELECT 'dossier/'||id FROM dossiers))
    END";

// Le périmètre existe-t-il : la Réception pour une vue, le dossier choisi pour un dossier ?
// L’import d’un de ses dossiers (la Réception pour une vue) est en cours tant que toutes ses
// lettres ne sont pas indexées.
const ETAT: &str = "WITH {DOSSIERS} SELECT
    CASE WHEN :mode='tout' THEN 1
         WHEN :mode IS NULL THEN EXISTS(SELECT 1 FROM folders WHERE account_id=:compte AND role='inbox')
         ELSE EXISTS(SELECT 1 FROM dossiers WHERE id=:dossier) END,
    EXISTS(SELECT 1 FROM folders f
        LEFT JOIN folder_imports i ON i.folder_id=f.id AND i.uidvalidity=f.uidvalidity
        WHERE f.account_id=:compte AND f.uidnext IS NOT 1 AND (i.folder_id IS NULL OR i.indexed<i.expected)
          AND CASE WHEN :mode IS NULL THEN f.role='inbox' ELSE f.id IN (SELECT id FROM dossiers) END)";

// Dossiers où la messagerie peut compléter l’index : ceux qui portent les lettres du
// périmètre et gardent une lettre sans texte indexé qui remplit les filtres.
const EN_LIGNE: &str = "WITH {DOSSIERS}
SELECT f.id,f.remote_path,f.uidvalidity FROM folders f
WHERE f.account_id=:compte AND f.uidvalidity IS NOT NULL AND CASE
        WHEN :perimetre IN ('reception','flux','justificatifs','tri') THEN f.role IS 'inbox'
        WHEN :perimetre='favoris' THEN f.role IS NOT 'trash' AND f.role IS NOT 'junk'
        WHEN :perimetre IN ('repondre_plus_tard','de_cote') THEN EXISTS(SELECT 1 FROM thread_marks k
            JOIN messages t ON (t.account_id,t.thread_id)=(k.account_id,k.thread_id)
            WHERE (k.account_id,k.mark)=(:compte,:perimetre) AND t.folder_id=f.id)
        ELSE f.id IN (SELECT id FROM dossiers)
      END
  AND EXISTS(SELECT 1 FROM messages m
      WHERE m.folder_id=f.id AND m.uidvalidity=f.uidvalidity AND {FILTRES} AND {SANS_TEXTE})
ORDER BY f.id";

/// Requête complète d’un modèle : ses blocs nommés remplacés, du plus large au plus fin.
fn assembler(modele: &str) -> String {
    modele
        .replace("{EXTRAIT}", EXTRAIT)
        .replace("{DOSSIERS}", DOSSIERS)
        .replace("{CANDIDATES}", CANDIDATES)
        .replace("{RETENUES}", RETENUES)
        .replace("{FILTRES}", FILTRES)
        .replace("{SANS_TEXTE}", SANS_TEXTE)
}

#[derive(Serialize)]
struct Expediteur {
    nom: Option<String>,
    adresse: Option<String>,
}

/// Fil trouvé, montré par sa lettre la plus récente qui correspond.
#[derive(Serialize)]
pub(super) struct Resultat {
    fil: String,
    message: String,
    objet: String,
    expediteur: Expediteur,
    extrait: String,
    /// Une recherche IMAP ne fournit que des UID, pas le passage du texte.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    distant: bool,
    date: i64,
    non_lu: bool,
    /// Lettres du fil qui correspondent dans ce périmètre.
    trouvees: i64,
    /// Décision du tri qui retient la lettre hors des listes.
    #[serde(skip_serializing_if = "Option::is_none")]
    tri: Option<String>,
    /// Dossier de la lettre montrée.
    dossier: i64,
}

#[derive(Serialize)]
struct Couverture {
    import_en_cours: bool,
    /// Lettres du périmètre connues de Pli : leur objet, leurs adresses sont indexés.
    lettres: i64,
    /// Lettres du périmètre dont le texte est aussi indexé.
    textes: i64,
}

#[derive(Serialize)]
pub(super) struct Recherche {
    compte: i64,
    requete: String,
    perimetre: String,
    sous_dossiers: bool,
    inclure_tri: bool,
    filtres: Filtres,
    /// Issue de la recherche sur la messagerie, quand elle est demandée.
    en_ligne: Option<&'static str>,
    resultats: Vec<Resultat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<Selection>,
    curseur_suivant: Option<String>,
    couverture: Couverture,
}

fn resultat(row: &Row<'_>) -> rusqlite::Result<Resultat> {
    // FTS5 ne découpe que les lettres de cette page, sans balisage HTML.
    let passage: Option<String> = row.get(11)?;
    Ok(Resultat {
        fil: row.get(0)?,
        message: row.get(1)?,
        objet: row.get(2)?,
        expediteur: Expediteur {
            nom: row.get(3)?,
            adresse: row.get(4)?,
        },
        distant: passage.is_none(),
        extrait: match passage {
            Some(texte) if !texte.is_empty() => texte,
            _ => row.get(5)?,
        },
        date: row.get(6)?,
        non_lu: row.get(7)?,
        trouvees: row.get(8)?,
        tri: row.get(9)?,
        dossier: row.get(10)?,
    })
}

fn resultats(
    db: &Connection,
    demande: &Demande,
    version: u32,
    en_ligne: Option<&str>,
    complete: bool,
    selection: bool,
) -> rusqlite::Result<(Vec<Resultat>, Option<Selection>)> {
    let (date, fil) = demande.apres.clone().unzip();
    let (perimetre, filtres) = (&demande.perimetre, &demande.identite.filtres);
    let parametres = named_params! {
        ":expression": demande.expression,
        ":compte": demande.compte,
        ":perimetre": perimetre.cle,
        ":tri": demande.identite.tri,
        ":mode": perimetre.mode,
        ":dossier": perimetre.dossier,
        ":depuis": filtres.depuis,
        ":avant": filtres.avant,
        ":pieces": filtres.pieces,
        ":en_ligne": en_ligne,
        // Le mot exclu peut être plus loin que l’extrait local.
        ":verifier_exclusions": complete && filtres.sans.is_some(),
        ":version": version,
    };
    if selection {
        let cibles = db
            .prepare_cached(&assembler(SELECTION))?
            .query_map(parametres, |ligne| ligne.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        return Ok((Vec::new(), Some(cibles)));
    }
    let limite = (demande.taille + 1) as i64;
    let mut page = parametres.to_vec();
    page.extend_from_slice(named_params! {
        ":date": date,
        ":fil": fil,
        ":limite": limite,
    });
    let resultats = db
        .prepare_cached(&assembler(RESULTATS))?
        .query_map(page.as_slice(), resultat)?
        .collect::<rusqlite::Result<_>>()?;
    Ok((resultats, None))
}

fn couverture(
    db: &Connection,
    demande: &Demande,
    version: u32,
) -> rusqlite::Result<Option<Couverture>> {
    let perimetre = &demande.perimetre;
    let (existe, import_en_cours): (bool, bool) = db.prepare_cached(&assembler(ETAT))?.query_row(
        named_params! {
            ":compte": demande.compte,
            ":mode": perimetre.mode,
            ":dossier": perimetre.dossier,
        },
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if !existe {
        return Ok(None);
    }
    let lettres = db.prepare_cached(&assembler(LETTRES))?.query_row(
        named_params! {
            ":compte": demande.compte,
            ":perimetre": perimetre.cle,
            ":mode": perimetre.mode,
            ":dossier": perimetre.dossier,
        },
        |r| r.get(0),
    )?;
    let textes = db.prepare_cached(&assembler(TEXTES))?.query_row(
        named_params! {
            ":compte": demande.compte,
            ":perimetre": perimetre.cle,
            ":tri": false,
            ":mode": perimetre.mode,
            ":dossier": perimetre.dossier,
            ":version": version,
        },
        |r| r.get(0),
    )?;
    Ok(Some(Couverture {
        import_en_cours,
        lettres,
        textes,
    }))
}

/// Dossiers à parcourir en ligne : (identifiant, chemin, génération).
pub(super) fn dossiers_en_ligne(
    db: &Connection,
    demande: &Demande,
    version: u32,
) -> rusqlite::Result<Vec<(i64, String, u32)>> {
    let (perimetre, filtres) = (&demande.perimetre, &demande.identite.filtres);
    db.prepare_cached(&assembler(EN_LIGNE))?
        .query_map(
            named_params! {
                ":compte": demande.compte,
                ":perimetre": perimetre.cle,
                ":mode": perimetre.mode,
                ":dossier": perimetre.dossier,
                ":depuis": filtres.depuis,
                ":avant": filtres.avant,
                ":pieces": filtres.pieces,
                ":version": version,
            },
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?
        .collect()
}

/// Page de résultats et couverture de l’index, lues dans une même photographie.
/// `None` quand le dossier du périmètre, ou la Réception d’une vue, manque au compte.
pub(super) fn chercher(
    db: &mut Connection,
    demande: &Demande,
    version: u32,
    en_ligne: Option<&EnLigne>,
    selection: bool,
) -> rusqlite::Result<Option<Recherche>> {
    let tx = db.transaction()?;
    let Some(couverture) = couverture(&tx, demande, version)? else {
        return Ok(None);
    };
    let trouvees = en_ligne
        .map(|e| serde_json::to_string(&e.lettres).expect("liste JSON de triplets d’entiers"));
    let complete = matches!(en_ligne, Some(e) if e.etat == "complete");
    let (mut resultats, selection) = resultats(
        &tx,
        demande,
        version,
        trouvees.as_deref(),
        complete,
        selection,
    )?;
    tx.commit()?;
    let curseur_suivant = (resultats.len() > demande.taille).then(|| {
        resultats.truncate(demande.taille);
        let dernier = &resultats[demande.taille - 1];
        demande.curseur(dernier.date, &dernier.fil)
    });
    let identite = &demande.identite;
    Ok(Some(Recherche {
        compte: demande.compte,
        requete: identite.requete.clone(),
        perimetre: identite.perimetre.clone(),
        sous_dossiers: identite.sous_dossiers,
        inclure_tri: identite.tri,
        filtres: identite.filtres.clone(),
        en_ligne: en_ligne.map(|e| e.etat),
        resultats,
        selection,
        curseur_suivant,
        couverture,
    }))
}
