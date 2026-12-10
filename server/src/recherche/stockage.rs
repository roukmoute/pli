use rusqlite::{Connection, Row, named_params};
use serde::Serialize;

use super::{Demande, Filtres};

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

// Candidates : les lettres que l’index trouve. L’index est lu en premier : seules ses
// lettres passent ensuite par le routage du tri.
const CANDIDATES: &str = "candidates AS MATERIALIZED (
    SELECT m.folder_id,m.uidvalidity,m.uid FROM message_search s
    CROSS JOIN messages m ON m.rowid=s.rowid
    WHERE message_search MATCH :expression AND {FILTRES}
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

// `:date` et `:fil` : fil après lequel reprend la page ; `:limite` : taille plus un.
const RESULTATS: &str = "WITH {DOSSIERS}, {CANDIDATES}, {RETENUES}, classees AS (
    SELECT *,count(*) OVER fil AS trouvees,
           row_number() OVER (fil ORDER BY received_at DESC,folder_id DESC,uidvalidity DESC,uid DESC) AS rang
    FROM retenues WINDOW fil AS (PARTITION BY thread_id)
)
SELECT c.thread_id,c.folder_id||'-'||c.uidvalidity||'-'||c.uid,m.subject,m.sender_name,
       m.sender_address,m.snippet,c.received_at,
       NOT EXISTS(SELECT 1 FROM json_each(c.flags) WHERE lower(value)='\\seen'),c.trouvees,c.tri,
       c.folder_id
FROM classees c CROSS JOIN messages m
  ON (m.account_id,m.folder_id,m.uidvalidity,m.uid)=(:compte,c.folder_id,c.uidvalidity,c.uid)
WHERE c.rang=1 AND (:date IS NULL OR (c.received_at,c.thread_id)<(:date,:fil))
ORDER BY c.received_at DESC,c.thread_id DESC LIMIT :limite";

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

/// Requête complète d’un modèle : ses blocs nommés remplacés, du plus large au plus fin.
fn assembler(modele: &str) -> String {
    modele
        .replace("{DOSSIERS}", DOSSIERS)
        .replace("{CANDIDATES}", CANDIDATES)
        .replace("{RETENUES}", RETENUES)
        .replace("{FILTRES}", FILTRES)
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
        dossier: row.get(10)?,
    })
}

fn resultats(db: &Connection, demande: &Demande) -> rusqlite::Result<Vec<Resultat>> {
    let (date, fil) = demande.apres.clone().unzip();
    let (perimetre, filtres) = (&demande.perimetre, &demande.identite.filtres);
    db.prepare_cached(&assembler(RESULTATS))?
        .query_map(
            named_params! {
                ":expression": demande.expression,
                ":compte": demande.compte,
                ":perimetre": perimetre.cle,
                ":tri": demande.identite.tri,
                ":mode": perimetre.mode,
                ":dossier": perimetre.dossier,
                ":depuis": filtres.depuis,
                ":avant": filtres.avant,
                ":pieces": filtres.pieces,
                ":date": date,
                ":fil": fil,
                ":limite": (demande.taille + 1) as i64,
            },
            resultat,
        )?
        .collect()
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
    let identite = &demande.identite;
    Ok(Some(Recherche {
        compte: demande.compte,
        requete: identite.requete.clone(),
        perimetre: identite.perimetre.clone(),
        sous_dossiers: identite.sous_dossiers,
        inclure_tri: identite.tri,
        filtres: identite.filtres.clone(),
        resultats,
        curseur_suivant,
        couverture,
    }))
}
