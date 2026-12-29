use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::deplacement::{Arrivee, archives, dupliquer, ouvrable, ranger, role};
use crate::{
    Error,
    db::Database,
    lecture::{Cle, enregistrer},
    tri::Destination,
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Genre {
    Etoile,
    SansEtoile,
    Lu,
    NonLu,
    Archiver,
    Corbeille,
    Restaurer,
    SupprimerDefinitivement,
    ViderDossier,
    Deplacer,
    Copier,
    VersIndesirables,
    SortirDesIndesirables,
    ChangerDestination,
    MarquerPile,
    RetirerPile,
}

impl Genre {
    fn nom(self) -> &'static str {
        match self {
            Self::Etoile => "etoile",
            Self::SansEtoile => "sans_etoile",
            Self::Lu => "lu",
            Self::NonLu => "non_lu",
            Self::Archiver => "archiver",
            Self::Corbeille => "corbeille",
            Self::Restaurer => "restaurer",
            Self::SupprimerDefinitivement => "supprimer_definitivement",
            Self::ViderDossier => "vider_dossier",
            Self::Deplacer => "deplacer",
            Self::Copier => "copier",
            Self::VersIndesirables => "vers_indesirables",
            Self::SortirDesIndesirables => "sortir_des_indesirables",
            Self::ChangerDestination => "changer_destination",
            Self::MarquerPile => "marquer_pile",
            Self::RetirerPile => "retirer_pile",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Pile {
    RepondrePlusTard,
    DeCote,
}
impl Pile {
    fn nom(self) -> &'static str {
        match self {
            Self::RepondrePlusTard => "repondre_plus_tard",
            Self::DeCote => "de_cote",
        }
    }
}

#[derive(Deserialize)]
pub(super) struct Demande {
    pub id: String,
    #[serde(rename = "type")]
    pub genre: Genre,
    pub vue: Option<String>,
    pub cibles: Vec<String>,
    /// Dossier d’arrivée d’un déplacement ou d’une copie. Pour une restauration,
    /// dossier des lettres dont l’origine est inconnue.
    pub destination: Option<i64>,
    /// Liste où lire désormais les lettres d’un changement de destination.
    pub vers: Option<Destination>,
    pub pile: Option<Pile>,
}

impl Demande {
    /// Vrai quand un changement de destination ne dit pas où classer ses lettres.
    pub fn sans_classement(&self) -> bool {
        match self.genre {
            Genre::ChangerDestination => self.vers.is_none(),
            Genre::MarquerPile | Genre::RetirerPile => self.pile.is_none(),
            _ => false,
        }
    }
}

/// Dossier d’arrivée qui manque pour enregistrer un déplacement.
#[derive(Debug, PartialEq)]
pub(super) enum Empechement {
    Archives,
    Corbeille,
    Origine,
    Destination,
    Indesirables,
    TriModifie,
}

#[derive(Serialize)]
struct Resultat {
    id: String,
    etat: String,
}

#[derive(Serialize)]
pub(super) struct Operation {
    id: String,
    #[serde(rename = "type")]
    genre: String,
    etat: String,
    revision: i64,
    resultats: Vec<Resultat>,
}

pub(super) fn lire(db: &Connection, compte: i64, id: &str) -> rusqlite::Result<Option<Operation>> {
    let connue: Option<(i64, String, String)> = db
        .query_row(
            "SELECT seq,kind,CASE WHEN a_verifier THEN 'a_verifier' ELSE state END
             FROM operations WHERE (account_id,id)=(?1,?2)",
            params![compte, id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((seq, genre, etat)) = connue else {
        return Ok(None);
    };
    let revision = db.query_row(
        "SELECT revision FROM account_revisions WHERE account_id=?1",
        [compte],
        |r| r.get(0),
    )?;
    let resultats = db
        .prepare_cached(
            "SELECT target,result FROM operation_results WHERE operation=?1 ORDER BY position",
        )?
        .query_map([seq], |r| {
            Ok(Resultat {
                id: r.get(0)?,
                etat: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(Operation {
        id: id.to_owned(),
        genre,
        etat,
        revision,
        resultats,
    }))
}

// Une lettre déjà rangée dans le dossier d’arrivée n’a pas à être déplacée.
// « Restaurer » ramène chaque lettre de la Corbeille ou des Indésirables vers son
// dossier d’origine. Une suppression définitive ne part que de la Corbeille.
// Seule une lettre de la boîte de réception change de destination, et seulement
// si elle n’y est pas déjà.
fn lettres(avec_tri: bool) -> String {
    let source = if avec_tri {
        "routed_messages"
    } else {
        "readable_messages"
    };
    format!("INSERT INTO operation_messages(operation,position,folder_id,uidvalidity,uid,previous,destination)
     SELECT o.seq,?2,m.folder_id,m.uidvalidity,m.uid,
            EXISTS(SELECT 1 FROM json_each(m.flags) WHERE lower(value)=lower(k.flag)),
            CASE WHEN o.kind IN ('restaurer','sortir_des_indesirables') THEN
                (SELECT g.id FROM folders g WHERE g.id=m.origin_folder AND g.uidvalidity IS NOT NULL)
            END
     FROM {source} m JOIN operations o ON o.seq=?1 AND o.account_id=m.account_id
     JOIN operation_kinds k ON k.kind=o.kind
     JOIN folders f ON f.id=m.folder_id
     WHERE m.folder_id IS NOT o.destination
       AND CASE o.kind WHEN 'supprimer_definitivement' THEN f.role IS 'trash'
                       WHEN 'sortir_des_indesirables' THEN f.role IS 'junk'
                       WHEN 'restaurer' THEN f.role IN ('trash','junk')
                       WHEN 'vider_dossier' THEN f.role IN ('trash','junk')
                       WHEN 'changer_destination' THEN
                           f.role IS 'inbox' AND m.destination IS NOT o.own_destination
                       ELSE 1 END
       AND ")
}

// Avec une vue, une cible désigne un fil et couvre ses lettres visibles dans cette vue :
// celles de sa destination ou de son dossier, ou ses lettres étoilées pour les Favoris.
// Sans vue, elle désigne une lettre. Pour vider un dossier, elle désigne ce dossier.
// Le compte de l’opération borne ces recherches.
fn viser(tx: &Connection, seq: i64, demande: &Demande) -> rusqlite::Result<()> {
    let mut cible = tx.prepare_cached("INSERT INTO operation_targets VALUES (?1,?2,?3)")?;
    // Une ligne de recherche désigne la conversation entière de cette boîte,
    // y compris les réponses qui ne contiennent pas le terme cherché.
    // Les lettres retenues par le tri exigent une inclusion explicite.
    let avec_tri = demande.vue.as_deref() == Some("recherche_tri")
        && matches!(
            demande.genre,
            Genre::Lu | Genre::NonLu | Genre::Corbeille | Genre::Archiver | Genre::Deplacer
        );
    let lettres = lettres(avec_tri);
    let mut fil = tx.prepare_cached(&format!(
        "{lettres}m.thread_id=?3 AND (?4 IN ('recherche','recherche_tri',m.destination,'dossier/' || m.folder_id)
             OR EXISTS(SELECT 1 FROM thread_marks t WHERE (t.account_id,t.thread_id,t.mark)=(m.account_id,m.thread_id,?4))
             OR (?4='favoris' AND f.role IS NOT 'trash' AND f.role IS NOT 'junk'
                 AND EXISTS(SELECT 1 FROM json_each(m.flags) WHERE lower(value)='\\flagged')))"
    ))?;
    let mut conversation = tx.prepare_cached(&format!(
        "{lettres}m.thread_id=?3 ORDER BY m.folder_id,m.uid LIMIT 1"
    ))?;
    let mut lettre = tx.prepare_cached(&format!(
        "{lettres}(m.folder_id,m.uidvalidity,m.uid)=(?3,?4,?5)"
    ))?;
    let mut dossier = tx.prepare_cached(&format!("{lettres}'dossier/' || m.folder_id=?3"))?;
    for (position, id) in demande.cibles.iter().enumerate() {
        let position = position as i64;
        cible.execute(params![seq, position, id])?;
        if matches!(demande.genre, Genre::MarquerPile | Genre::RetirerPile) {
            conversation.execute(params![seq, position, id])?;
        } else if let Genre::ViderDossier = demande.genre {
            dossier.execute(params![seq, position, id])?;
        } else if let Some(vue) = &demande.vue {
            fil.execute(params![seq, position, id, vue])?;
        } else if let Some(cle) = Cle::lire(id) {
            lettre.execute(params![seq, position, cle.dossier, cle.generation, cle.uid])?;
        }
    }
    Ok(())
}

// « Tout vider » vise le tri d'une seule boîte à la révision confirmée.
// La vérification et le déplacement sont dans la même transaction. Une
// nouvelle arrivée oblige donc à confirmer de nouveau. Les anciennes
// lettres déjà admises du même expéditeur n'ont pas cet état de tri.
fn viser_tri(tx: &Connection, compte: i64, seq: i64, cibles: &[String]) -> rusqlite::Result<bool> {
    let revision: i64 = tx.query_row(
        "SELECT revision FROM account_revisions WHERE account_id=?1",
        [compte],
        |r| r.get(0),
    )?;
    let cible = format!("tri/{compte}/{revision}");
    if cibles != std::slice::from_ref(&cible) {
        return Ok(false);
    }
    tx.execute(
        "INSERT INTO operation_targets VALUES (?1,0,?2)",
        params![seq, cible],
    )?;
    tx.execute(
        "INSERT INTO operation_messages(operation,position,folder_id,uidvalidity,uid,previous)
         SELECT ?1,0,folder_id,uidvalidity,uid,0 FROM routed_messages
         WHERE account_id=?2 AND screening_state='en_attente'",
        params![seq, compte],
    )?;
    Ok(true)
}

// Seuls les fils dont une lettre est visible dans le compte ont une cible validée.
fn appliquer_pile(
    tx: &Connection,
    compte: i64,
    seq: i64,
    genre: Genre,
    pile: Pile,
) -> rusqlite::Result<()> {
    let cibles = "SELECT t.target FROM operation_targets t WHERE t.operation=?2
                  AND EXISTS(SELECT 1 FROM operation_messages m
                             WHERE (m.operation,m.position)=(t.operation,t.position))";
    let sql = match genre {
        Genre::MarquerPile => format!(
            "INSERT INTO thread_marks(account_id,thread_id,mark)
             SELECT ?1,target,?3 FROM ({cibles}) WHERE true
             ON CONFLICT(account_id,thread_id) DO UPDATE SET mark=excluded.mark
             WHERE thread_marks.mark!=excluded.mark"
        ),
        Genre::RetirerPile => format!(
            "DELETE FROM thread_marks WHERE account_id=?1 AND mark=?3 AND thread_id IN ({cibles})"
        ),
        _ => return Ok(()),
    };
    tx.execute(&sql, params![compte, seq, pile.nom()])?;
    Ok(())
}

// Dossier d’arrivée fixé pour toute l’opération à son enregistrement.
fn arrivee(
    tx: &Connection,
    compte: i64,
    demande: &Demande,
) -> rusqlite::Result<Result<Option<i64>, Empechement>> {
    Ok(match (demande.genre, demande.destination) {
        (Genre::Archiver, _) => archives(tx, compte)?.map(Some).ok_or(Empechement::Archives),
        (Genre::Corbeille, _) => role(tx, compte, "trash")?
            .map(Some)
            .ok_or(Empechement::Corbeille),
        (Genre::VersIndesirables, _) => role(tx, compte, "junk")?
            .map(Some)
            .ok_or(Empechement::Indesirables),
        // Sortie des Indésirables sans origine connue, une lettre rejoint la boîte de réception.
        (Genre::SortirDesIndesirables, _) => Ok(role(tx, compte, "inbox")?),
        // Repli choisi par l’utilisateur pour les lettres sans dossier d’origine.
        (Genre::Restaurer, Some(choix)) => Ok(ouvrable(tx, compte, choix)?),
        // Le dossier choisi a pu disparaître depuis l’affichage du sélecteur.
        (Genre::Deplacer | Genre::Copier, choix) => match choix {
            Some(choix) => ouvrable(tx, compte, choix)?,
            None => None,
        }
        .map(Some)
        .ok_or(Empechement::Destination),
        _ => Ok(None),
    })
}

/// Enregistre l’opération, sa projection et la révision du compte dans une seule transaction.
/// Sans dossier d’arrivée pour un déplacement demandé, rien n’est enregistré.
pub(super) fn creer(
    db: &Database,
    compte: i64,
    demande: &Demande,
) -> Result<Result<Operation, Empechement>, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    // Un identifiant déjà connu rend son résultat sans rien réappliquer.
    if let Some(connue) = lire(&tx, compte, &demande.id)? {
        return Ok(Ok(connue));
    }
    let destination = match arrivee(&tx, compte, demande)? {
        Ok(destination) => destination,
        Err(empechement) => return Ok(Err(empechement)),
    };
    tx.execute(
        "INSERT INTO operations(account_id,id,kind,destination,own_destination,thread_mark)
         SELECT ?1,?2,k.kind,?4,CASE WHEN k.kind='changer_destination' THEN ?5 END,
                CASE WHEN k.kind IN ('marquer_pile','retirer_pile') THEN ?6 END
         FROM operation_kinds k WHERE k.kind=?3",
        params![
            compte,
            demande.id,
            demande.genre.nom(),
            destination,
            demande.vers.as_ref().map(Destination::valeur),
            demande.pile.map(Pile::nom)
        ],
    )?;
    let seq = tx.last_insert_rowid();
    if let (Genre::Corbeille, Some("tri")) = (demande.genre, demande.vue.as_deref()) {
        if !viser_tri(&tx, compte, seq, &demande.cibles)? {
            return Ok(Err(Empechement::TriModifie));
        }
    } else {
        viser(&tx, seq, demande)?;
    }
    if let Some(pile) = demande.pile {
        appliquer_pile(&tx, compte, seq, demande.genre, pile)?;
    }
    // Une lettre à restaurer sans origine connue attend que l’utilisateur choisisse un dossier.
    let sans_arrivee: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM operation_messages m JOIN operations o ON o.seq=m.operation
                       WHERE o.seq=?1 AND o.kind='restaurer'
                         AND coalesce(m.destination,o.destination) IS NULL)",
        [seq],
        |r| r.get(0),
    )?;
    if sans_arrivee {
        return Ok(Err(Empechement::Origine));
    }
    tx.execute(
        "UPDATE messages SET flags=CASE WHEN k.expected THEN json_insert(messages.flags,'$[#]',k.flag)
           ELSE (SELECT json_group_array(value) FROM json_each(messages.flags) WHERE lower(value)!=lower(k.flag)) END
         FROM operations o JOIN operation_kinds k ON k.kind=o.kind
         WHERE o.seq=?1 AND messages.account_id=o.account_id
           AND (messages.folder_id,messages.uidvalidity,messages.uid) IN
               (SELECT folder_id,uidvalidity,uid FROM operation_messages WHERE operation=o.seq)
           AND EXISTS(SELECT 1 FROM json_each(messages.flags) WHERE lower(value)=lower(k.flag)) != k.expected",
        [seq],
    )?;
    // Une lettre à déplacer ou à effacer quitte ses listes dès l’enregistrement.
    // Une lettre copiée y reste.
    tx.execute(
        "UPDATE messages SET moving=1 FROM operations o JOIN operation_kinds k ON k.kind=o.kind
         WHERE o.seq=?1 AND k.flag IS NULL AND NOT k.copies AND NOT k.local
           AND messages.account_id=o.account_id
           AND (messages.folder_id,messages.uidvalidity,messages.uid) IN
               (SELECT folder_id,uidvalidity,uid FROM operation_messages WHERE operation=o.seq)",
        [seq],
    )?;
    // Un changement de destination s’applique sur-le-champ : la messagerie n’y prend
    // aucune part, et ses lettres sont aussitôt confirmées.
    tx.execute(
        "UPDATE messages SET own_destination=o.own_destination
         FROM operations o
         WHERE o.seq=?1 AND o.kind='changer_destination' AND messages.account_id=o.account_id
           AND (messages.folder_id,messages.uidvalidity,messages.uid) IN
               (SELECT folder_id,uidvalidity,uid FROM operation_messages WHERE operation=o.seq)",
        [seq],
    )?;
    tx.execute(
        "UPDATE operation_messages SET result='confirme'
         WHERE operation=?1 AND (SELECT k.local FROM operations o
                                 JOIN operation_kinds k ON k.kind=o.kind WHERE o.seq=?1)",
        [seq],
    )?;
    tx.execute(
        "UPDATE operations SET state='confirmee' WHERE seq=?1
           AND EXISTS (SELECT 1 FROM operation_messages WHERE operation=?1)
           AND NOT EXISTS (SELECT 1 FROM operation_messages
                           WHERE operation=?1 AND result='en_attente')",
        [seq],
    )?;
    // Sans lettre atteinte, il n’y a rien à appliquer chez l’hébergeur.
    tx.execute(
        "UPDATE operations SET state='refusee' WHERE seq=?1
           AND NOT EXISTS (SELECT 1 FROM operation_messages WHERE operation=?1)",
        [seq],
    )?;
    let operation =
        lire(&tx, compte, &demande.id)?.ok_or("Opération illisible après son enregistrement.")?;
    tx.commit()?;
    Ok(Ok(operation))
}

pub(crate) fn comptes_en_attente(db: &Database) -> Result<Vec<i64>, Error> {
    let reader = db.reader()?;
    let comptes = reader
        .prepare(
            "SELECT DISTINCT account_id FROM operations WHERE state='en_attente' AND NOT a_verifier",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(comptes)
}

/// Ce que la messagerie doit faire des lettres d’un lot.
pub(crate) enum Action {
    Drapeau {
        drapeau: String,
        valeur: bool,
    },
    /// Sans arrivée quand le dossier prévu a disparu depuis l’enregistrement.
    Deplacement(Option<Arrivee>),
    /// Ajoute les lettres au dossier d’arrivée sans les retirer du leur.
    Copie(Option<Arrivee>),
    /// Efface les lettres pour de bon.
    Suppression,
}

/// Lettres d’un même dossier à modifier par une seule série de commandes IMAP.
pub(crate) struct Lot {
    pub(super) seq: i64,
    pub(crate) dossier: i64,
    pub generation: u32,
    /// Absent quand le dossier a disparu ou changé de génération.
    pub chemin: Option<String>,
    // Dossier d’arrivée prévu pour ces lettres, s’il existe encore.
    prevue: Option<i64>,
    pub action: Action,
    pub uids: Vec<u32>,
}

/// Premier lot de la plus ancienne opération en attente du compte :
/// des lettres d’un même dossier, promises au même dossier d’arrivée.
pub(crate) fn prochain(db: &Database, compte: i64) -> Result<Option<Lot>, Error> {
    let reader = db.reader()?;
    let premier = reader
        .query_row(
            "SELECT o.seq,m.folder_id,m.uidvalidity,f.remote_path,
                    k.flag AS drapeau,k.expected AS valeur,k.expunges AS efface,k.copies AS copie,
                    coalesce(m.destination,o.destination) AS prevue,
                    a.id AS arrivee,a.uidvalidity AS generation_arrivee,
                    a.remote_path AS chemin_arrivee
             FROM operations o
             JOIN operation_kinds k ON k.kind=o.kind
             JOIN operation_messages m ON m.operation=o.seq AND m.result='en_attente'
             LEFT JOIN folders f ON f.id=m.folder_id AND f.uidvalidity=m.uidvalidity
             LEFT JOIN folders a ON a.id=coalesce(m.destination,o.destination)
                 AND a.uidvalidity IS NOT NULL
             WHERE o.account_id=?1 AND o.state='en_attente' AND NOT o.a_verifier
             ORDER BY o.seq,m.folder_id,m.uidvalidity,prevue LIMIT 1",
            [compte],
            |r| {
                let action = match r.get::<_, Option<String>>("drapeau")? {
                    Some(drapeau) => Action::Drapeau {
                        drapeau,
                        valeur: r.get("valeur")?,
                    },
                    None if r.get("efface")? => Action::Suppression,
                    None if r.get("copie")? => Action::Copie(Arrivee::lire(r)?),
                    None => Action::Deplacement(Arrivee::lire(r)?),
                };
                Ok(Lot {
                    seq: r.get(0)?,
                    dossier: r.get(1)?,
                    generation: r.get(2)?,
                    chemin: r.get(3)?,
                    prevue: r.get("prevue")?,
                    action,
                    uids: Vec::new(),
                })
            },
        )
        .optional()?;
    let Some(mut lot) = premier else {
        return Ok(None);
    };
    lot.uids = reader
        .prepare_cached(
            "SELECT DISTINCT m.uid FROM operation_messages m JOIN operations o ON o.seq=m.operation
             WHERE m.operation=?1 AND (m.folder_id,m.uidvalidity)=(?2,?3) AND m.result='en_attente'
               AND coalesce(m.destination,o.destination) IS ?4
             ORDER BY m.uid LIMIT 100",
        )?
        .query_map(
            params![lot.seq, lot.dossier, lot.generation, lot.prevue],
            |r| r.get(0),
        )?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(lot))
}

/// Sort d’une lettre que la commande de déplacement a trouvée dans son dossier.
#[derive(Clone, Copy)]
pub(crate) enum Sort {
    /// Partie, avec son UID d’arrivée quand le serveur le communique.
    Partie(Option<u32>),
    Restee,
}

/// Réponse de l’hébergeur aux commandes d’un lot.
pub(crate) enum Depot {
    /// Pour chaque lettre rendue par le serveur, vrai si le drapeau a l’état attendu.
    Applique(BTreeMap<u32, bool>),
    /// Sort des lettres trouvées avant le déplacement. La génération est celle
    /// du dossier d’arrivée, annoncée avec les nouveaux UID.
    Deplace {
        generation: Option<u32>,
        sorts: BTreeMap<u32, Sort>,
    },
    Refuse,
}

#[derive(Clone, Copy)]
pub(super) enum Issue {
    Confirme,
    Refuse,
    Absent,
}

impl Issue {
    fn nom(self) -> &'static str {
        match self {
            Self::Confirme => "confirme",
            Self::Refuse => "refuse",
            Self::Absent => "absent",
        }
    }
}

impl Depot {
    fn issue(&self, uid: u32) -> Issue {
        match self {
            Self::Refuse => Issue::Refuse,
            Self::Applique(etats) => match etats.get(&uid) {
                Some(true) => Issue::Confirme,
                Some(false) => Issue::Refuse,
                None => Issue::Absent,
            },
            Self::Deplace { sorts, .. } => match sorts.get(&uid) {
                Some(Sort::Partie(_)) => Issue::Confirme,
                Some(Sort::Restee) => Issue::Refuse,
                None => Issue::Absent,
            },
        }
    }

    /// UID d’arrivée de la lettre, s’il appartient à la génération connue du dossier.
    pub(super) fn rattachement(&self, uid: u32, connue: u32) -> Option<u32> {
        match self {
            Self::Deplace { generation, sorts } if *generation == Some(connue) => {
                match sorts.get(&uid) {
                    Some(Sort::Partie(nouveau)) => *nouveau,
                    _ => None,
                }
            }
            _ => None,
        }
    }
}

// Une intention plus récente sur la même lettre et le même drapeau garde la main :
// elle hérite de l’état d’avant. Sinon la projection retrouve cet état.
fn retablir(
    tx: &Connection,
    compte: i64,
    lot: &Lot,
    drapeau: &str,
    uid: u32,
) -> rusqlite::Result<()> {
    let lettre = params![lot.seq, lot.dossier, lot.generation, uid];
    let precedent: bool = tx.query_row(
        "SELECT previous FROM operation_messages
         WHERE operation=?1 AND (folder_id,uidvalidity,uid)=(?2,?3,?4) LIMIT 1",
        lettre,
        |r| r.get(0),
    )?;
    let suivante: Option<i64> = tx.query_row(
        "SELECT min(o.seq) FROM operations o
         JOIN operation_kinds k ON k.kind=o.kind
         JOIN operation_messages m ON m.operation=o.seq AND m.result='en_attente'
         JOIN operations refusee ON refusee.seq=?1
         JOIN operation_kinds kr ON kr.kind=refusee.kind
         WHERE o.seq>refusee.seq AND o.account_id=refusee.account_id AND k.flag=kr.flag
           AND o.state='en_attente' AND (m.folder_id,m.uidvalidity,m.uid)=(?2,?3,?4)",
        lettre,
        |r| r.get(0),
    )?;
    let Some(suivante) = suivante else {
        let cle = Cle {
            dossier: lot.dossier,
            generation: lot.generation,
            uid,
        };
        return enregistrer(tx, compte, cle, drapeau, precedent);
    };
    tx.execute(
        "UPDATE operation_messages SET previous=?5
         WHERE operation=?1 AND (folder_id,uidvalidity,uid)=(?2,?3,?4)",
        params![suivante, lot.dossier, lot.generation, uid, precedent],
    )?;
    Ok(())
}

/// Inscrit le résultat de chaque lettre du lot, rétablit les refus puis clôt l’opération
/// quand plus aucune de ses lettres n’attend.
pub(crate) fn conclure(db: &Database, compte: i64, lot: &Lot, depot: &Depot) -> Result<(), Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    for &uid in &lot.uids {
        let issue = depot.issue(uid);
        // Une lettre disparue après une commande déjà envoyée est partie avec elle.
        tx.execute(
            "UPDATE operation_messages
             SET result=CASE WHEN attempted AND ?5='absent' THEN 'confirme' ELSE ?5 END
             WHERE operation=?1 AND (folder_id,uidvalidity,uid)=(?2,?3,?4)",
            params![lot.seq, lot.dossier, lot.generation, uid, issue.nom()],
        )?;
        match (&lot.action, issue) {
            (Action::Drapeau { .. }, Issue::Confirme) => {}
            (Action::Drapeau { drapeau, .. }, _) => retablir(&tx, compte, lot, drapeau, uid)?,
            (Action::Deplacement(arrivee), issue) => {
                ranger(&tx, compte, lot, uid, issue, arrivee.as_ref(), depot)?
            }
            (Action::Suppression, issue) => ranger(&tx, compte, lot, uid, issue, None, depot)?,
            (Action::Copie(arrivee), _) => {
                dupliquer(&tx, compte, lot, uid, arrivee.as_ref(), depot)?
            }
        }
    }
    tx.execute(
        "UPDATE operations SET state=CASE WHEN EXISTS
             (SELECT 1 FROM operation_messages WHERE operation=?1 AND result='confirme')
             THEN 'confirmee' ELSE 'refusee' END
         WHERE seq=?1 AND NOT EXISTS
             (SELECT 1 FROM operation_messages WHERE operation=?1 AND result='en_attente')",
        [lot.seq],
    )?;
    tx.commit()?;
    Ok(())
}
