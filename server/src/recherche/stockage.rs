use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;

use super::Demande;

// ?2 compte, ?3 périmètre, ?4 tri ajouté, ?5 dossier du périmètre. Une lettre candidate
// appartient au périmètre comme à la liste de même nom (`list_members`). L’index est lu
// en premier : seules ses lettres passent ensuite par le routage du tri.
const RETENUES: &str = "retenues AS (
    SELECT r.thread_id,r.received_at,r.folder_id,r.uidvalidity,r.uid,r.flags,
           CASE WHEN r.screening_state IN ('en_attente','refuse') THEN r.screening_state END AS tri
    FROM candidates t
    CROSS JOIN routed_messages r
      ON (r.account_id,r.folder_id,r.uidvalidity,r.uid)=(?2,t.folder_id,t.uidvalidity,t.uid)
    CROSS JOIN folders f ON f.id=r.folder_id
    WHERE CASE
            WHEN ?3 IN ('reception','flux','justificatifs') THEN r.destination=?3
            WHEN ?3='tri' OR (f.role IS 'inbox' AND r.destination IS NULL) THEN 0
            WHEN ?3='favoris' THEN f.role IS NOT 'trash' AND f.role IS NOT 'junk'
                 AND EXISTS(SELECT 1 FROM json_each(r.flags) WHERE lower(value)='\\flagged')
            WHEN ?3 IN ('repondre_plus_tard','de_cote') THEN EXISTS(SELECT 1 FROM thread_marks k
                 WHERE (k.account_id,k.thread_id,k.mark)=(?2,r.thread_id,?3))
            ELSE r.folder_id=?5
          END
       OR ((?4 OR ?3='tri') AND r.screening_state IN ('en_attente','refuse'))
)";

// ?1 expression FTS5, ?6 et ?7 date et fil après lesquels reprend la page, ?8 limite.
const RESULTATS: &str = "WITH candidates AS MATERIALIZED (
    SELECT m.folder_id,m.uidvalidity,m.uid FROM message_search s
    CROSS JOIN messages m ON m.rowid=s.rowid
    WHERE message_search MATCH ?1 AND m.account_id=?2 AND (?5 IS NULL OR m.folder_id=?5)
), {RETENUES}, classees AS (
    SELECT *,count(*) OVER fil AS trouvees,
           row_number() OVER (fil ORDER BY received_at DESC,folder_id DESC,uidvalidity DESC,uid DESC) AS rang
    FROM retenues WINDOW fil AS (PARTITION BY thread_id)
)
SELECT c.thread_id,c.folder_id||'-'||c.uidvalidity||'-'||c.uid,m.subject,m.sender_name,
       m.sender_address,m.snippet,c.received_at,
       NOT EXISTS(SELECT 1 FROM json_each(c.flags) WHERE lower(value)='\\seen'),c.trouvees,c.tri
FROM classees c CROSS JOIN messages m
  ON (m.account_id,m.folder_id,m.uidvalidity,m.uid)=(?2,c.folder_id,c.uidvalidity,c.uid)
WHERE c.rang=1 AND (?6 IS NULL OR (c.received_at,c.thread_id)<(?6,?7))
ORDER BY c.received_at DESC,c.thread_id DESC LIMIT ?8";

// ?1 version du rendu : seul un rendu à jour a son texte dans l’index.
const TEXTES: &str = "WITH candidates AS (
    SELECT folder_id,uidvalidity,uid FROM message_bodies
    WHERE account_id=?2 AND render_version=?1 AND (?5 IS NULL OR folder_id=?5)
), {RETENUES}
SELECT count(*) FROM retenues";

// Lettres du périmètre, comptées par les listes, ou par le routage pour le tri.
const LETTRES: &str = "SELECT CASE WHEN ?2='tri'
    THEN (SELECT count(*) FROM routed_messages
          WHERE account_id=?1 AND screening_state IN ('en_attente','refuse'))
    ELSE (SELECT coalesce(sum(message_count),0) FROM list_threads WHERE account_id=?1 AND scope=?2)
    END";

// L’import du dossier, ou de la Réception pour une vue, est en cours tant que toutes ses
// lettres ne sont pas indexées. Un dossier inconnu du compte ne rend aucune ligne.
const IMPORT: &str = "SELECT f.uidnext IS NOT 1 AND (i.folder_id IS NULL OR i.indexed<i.expected)
    FROM folders f LEFT JOIN folder_imports i ON i.folder_id=f.id AND i.uidvalidity=f.uidvalidity
    WHERE f.account_id=?1 AND CASE WHEN ?2 IS NULL THEN f.role='inbox' ELSE f.id=?2 END";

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
    date: i64,
    non_lu: bool,
    /// Lettres du fil qui correspondent dans ce périmètre.
    trouvees: i64,
    /// Décision du tri qui retient la lettre hors des listes.
    #[serde(skip_serializing_if = "Option::is_none")]
    tri: Option<String>,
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
    inclure_tri: bool,
    resultats: Vec<Resultat>,
    curseur_suivant: Option<String>,
    couverture: Couverture,
}

fn resultat(row: &Row<'_>) -> rusqlite::Result<Resultat> {
    Ok(Resultat {
        fil: row.get(0)?,
        message: row.get(1)?,
        objet: row.get(2)?,
        expediteur: Expediteur {
            nom: row.get(3)?,
            adresse: row.get(4)?,
        },
        extrait: row.get(5)?,
        date: row.get(6)?,
        non_lu: row.get(7)?,
        trouvees: row.get(8)?,
        tri: row.get(9)?,
    })
}

fn resultats(db: &Connection, demande: &Demande) -> rusqlite::Result<Vec<Resultat>> {
    let (date, fil) = demande.apres.clone().unzip();
    db.prepare_cached(&RESULTATS.replace("{RETENUES}", RETENUES))?
        .query_map(
            params![
                demande.expression,
                demande.compte,
                demande.perimetre.cle,
                demande.tri,
                demande.perimetre.dossier,
                date,
                fil,
                (demande.taille + 1) as i64
            ],
            resultat,
        )?
        .collect()
}

fn couverture(
    db: &Connection,
    demande: &Demande,
    version: u32,
) -> rusqlite::Result<Option<Couverture>> {
    let (compte, perimetre) = (demande.compte, &demande.perimetre);
    let Some(import_en_cours) = db
        .prepare_cached(IMPORT)?
        .query_row(params![compte, perimetre.dossier], |r| r.get(0))
        .optional()?
    else {
        return Ok(None);
    };
    let lettres = db
        .prepare_cached(LETTRES)?
        .query_row(params![compte, perimetre.cle], |r| r.get(0))?;
    let textes = db
        .prepare_cached(&TEXTES.replace("{RETENUES}", RETENUES))?
        .query_row(
            params![version, compte, perimetre.cle, false, perimetre.dossier],
            |r| r.get(0),
        )?;
    Ok(Some(Couverture {
        import_en_cours,
        lettres,
        textes,
    }))
}

/// Page de résultats et couverture de l’index, lues dans une même photographie.
/// `None` quand le dossier du périmètre, ou la Réception d’une vue, manque au compte.
pub(super) fn chercher(
    db: &mut Connection,
    demande: &Demande,
    version: u32,
) -> rusqlite::Result<Option<Recherche>> {
    let tx = db.transaction()?;
    let Some(couverture) = couverture(&tx, demande, version)? else {
        return Ok(None);
    };
    let mut resultats = resultats(&tx, demande)?;
    tx.commit()?;
    let curseur_suivant = (resultats.len() > demande.taille).then(|| {
        resultats.truncate(demande.taille);
        let dernier = &resultats[demande.taille - 1];
        demande.curseur(dernier.date, &dernier.fil)
    });
    Ok(Some(Recherche {
        compte: demande.compte,
        requete: demande.requete.clone(),
        perimetre: demande.perimetre.cle.clone(),
        inclure_tri: demande.tri,
        resultats,
        curseur_suivant,
        couverture,
    }))
}
