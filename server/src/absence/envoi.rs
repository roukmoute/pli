//! Décision prise à l’arrivée en Réception, dans la transaction qui indexe la lettre.
//! Aucun aller-retour IMAP supplémentaire. Le navigateur ne soumet jamais la réponse.
use crate::Error;
use mail_builder::{MessageBuilder, headers::raw::Raw};
use mail_parser::Headers;
use rusqlite::{Connection, OptionalExtension, Transaction, params};

#[cfg(test)]
mod tests;

pub(crate) const CHAMPS: &str = " RETURN-PATH AUTO-SUBMITTED PRECEDENCE LIST-ID LIST-UNSUBSCRIBE LIST-POST LIST-HELP MAILING-LIST X-MAILING-LIST X-AUTO-RESPONSE-SUPPRESS X-AUTOREPLY X-AUTORESPOND X-SPAM-FLAG X-SPAM-STATUS X-SPAM CONTENT-TYPE FEEDBACK-ID";

pub(crate) fn actif(db: &Connection, compte: i64) -> rusqlite::Result<bool> {
    db.prepare_cached("SELECT EXISTS(SELECT 1 FROM away_settings WHERE account_id=?1 AND enabled
        AND (starts_at IS NULL OR starts_at<=unixepoch()) AND (ends_at IS NULL OR ends_at>unixepoch()))")?
        .query_row([compte], |r|r.get(0))
}

fn automatique(entetes: &Headers<'_>) -> bool {
    [
        "List-Id",
        "List-Unsubscribe",
        "List-Post",
        "List-Help",
        "Mailing-List",
        "X-Mailing-List",
        "X-Auto-Response-Suppress",
        "X-Autoreply",
        "X-Autorespond",
        "Feedback-ID",
    ]
    .iter()
    .any(|champ| entetes.all(*champ).next().is_some())
}

fn suspect(entetes: &Headers<'_>) -> bool {
    [
        ("Auto-Submitted", "no"),
        ("Precedence", "normal"),
        ("X-Spam-Flag", "no"),
        ("X-Spam-Status", "no"),
        ("X-Spam", "no"),
    ]
    .into_iter()
    .any(|(champ, permis)| {
        entetes.all(champ).any(|h| {
            let v = String::from_utf8_lossy(h.raw_value());
            let premier = v.trim().split([',', ';', ' ']).next().unwrap_or_default();
            !premier.eq_ignore_ascii_case(permis)
        })
    })
}

fn robot(expediteur: &str) -> bool {
    let local = expediteur
        .split('@')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
        .replace(['-', '_', '.'], "");
    [
        "noreply",
        "donotreply",
        "nepasrepondre",
        "mailerdaemon",
        "postmaster",
        "bounce",
        "newsletter",
        "notification",
        "automated",
        "autoresponder",
        "robot",
        "receipt",
    ]
    .iter()
    .any(|s| local.contains(s))
}

/// On répond au chemin de retour uniquement s’il correspond au De unique que le tri
/// a évalué. Ni Reply-To ni une adresse dans le corps ne peuvent détourner la réponse.
pub(crate) fn personnel(h: Headers<'_>, de: &str) -> bool {
    let mut retours = h.all("Return-Path");
    let Some(retour) = retours.next() else {
        return false;
    };
    let valeur = String::from_utf8_lossy(retour.raw_value());
    if !valeur.trim().eq_ignore_ascii_case(&format!("<{de}>")) || retours.next().is_some() {
        return false;
    }
    let rapport = h.all("Content-Type").any(|c| {
        String::from_utf8_lossy(c.raw_value())
            .to_ascii_lowercase()
            .contains("multipart/report")
    });
    !rapport
        && !automatique(&h)
        && !suspect(&h)
        && !robot(de)
        && de.parse::<lettre::Address>().is_ok()
}

fn transactionnel(objet: &str) -> bool {
    let objet = objet.to_lowercase().replace('’', "'");
    [
        "[spam]",
        "***spam",
        "newsletter",
        "confirmation de commande",
        "confirmation de votre commande",
        "order confirmation",
        "confirmation d'achat",
        "votre reçu",
        "votre facture",
        "reçu de paiement",
        "your receipt",
        "your invoice",
        "payment receipt",
        "notification automatique",
        "automatic reply",
        "réponse automatique",
        "out of office",
        "undeliverable",
        "delivery status notification",
    ]
    .iter()
    .any(|s| objet.contains(s))
}

struct Reponse {
    de: String,
    vers: String,
    parent: Option<String>,
    objet: String,
    message: String,
    id: String,
}

const OBJET: &str = "Auto: Réponse d’absence";

impl Reponse {
    fn composer(&self, message_id: &str) -> Result<Vec<u8>, Error> {
        let mut lettre = MessageBuilder::new()
            .from(self.de.as_str())
            .to(self.vers.as_str())
            .message_id(message_id)
            .subject(OBJET)
            .header("Auto-Submitted", Raw::new("auto-replied"))
            .header("X-Auto-Response-Suppress", Raw::new("All"))
            .text_body(self.message.as_str());
        if let Some(parent) = self
            .parent
            .as_deref()
            .filter(|id| id.parse::<lettre::Address>().is_ok())
        {
            lettre = lettre.in_reply_to(parent).references(parent);
        }
        Ok(lettre.write_to_vec()?)
    }
}

// Le message doit être adressé à cette boîte et arrivé pendant la période active.
// Le contrôle du tri intervient après la création éventuelle d’un nouvel expéditeur.
const CANDIDAT: &str = "
    SELECT a.address,m.sender_address,m.message_id,m.subject,s.message,lower(hex(randomblob(16)))
    FROM messages m JOIN accounts a ON a.id=m.account_id
    JOIN away_settings s ON s.account_id=a.id
    JOIN sender_decisions d ON d.account_id=a.id AND d.address=m.sender_address
    WHERE (m.account_id,m.folder_id,m.uidvalidity,m.uid)=(?1,?2,?3,?4)
      AND s.enabled AND m.received_at>=s.enabled_at
      AND (s.starts_at IS NULL OR (s.starts_at<=unixepoch() AND m.received_at>=s.starts_at))
      AND (s.ends_at IS NULL OR (s.ends_at>unixepoch() AND m.received_at<s.ends_at))
      AND (d.state='accepte' OR (d.state='en_attente' AND s.include_pending))
      AND NOT EXISTS (SELECT 1 FROM accounts own WHERE own.user_id=a.user_id AND own.address=m.sender_address COLLATE NOCASE)
      AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.account_id=a.id AND i.address=m.sender_address)
      AND EXISTS (SELECT 1 FROM json_each(m.recipients) groupe, json_each(groupe.value) r
          WHERE json_extract(r.value,'$.address')=a.address COLLATE NOCASE
          OR EXISTS(SELECT 1 FROM identities i WHERE i.account_id=a.id AND i.address=json_extract(r.value,'$.address')))
      AND NOT EXISTS (SELECT 1 FROM json_each(m.flags) WHERE lower(value) IN ('$junk','junk','\\deleted','\\draft'))
      AND NOT EXISTS (SELECT 1 FROM away_recent r WHERE r.account_id=a.id AND r.sender=m.sender_address
                      AND r.reserved_at>unixepoch()-604800)";

pub(crate) fn preparer(
    tx: &Transaction<'_>,
    compte: i64,
    dossier: i64,
    validite: u32,
    uid: u32,
) -> Result<bool, Error> {
    let Some(r) = tx
        .prepare_cached(CANDIDAT)?
        .query_row(params![compte, dossier, validite, uid], |l| {
            Ok(Reponse {
                de: l.get(0)?,
                vers: l.get(1)?,
                parent: l.get(2)?,
                objet: l.get(3)?,
                message: l.get(4)?,
                id: l.get(5)?,
            })
        })
        .optional()?
    else {
        return Ok(false);
    };
    if transactionnel(&r.objet) {
        return Ok(false);
    }
    let id_message = format!("{}@{}", r.id, r.de.rsplit('@').next().unwrap_or_default());
    let mime = r.composer(&id_message)?;
    tx.execute(
        "DELETE FROM away_recent WHERE account_id=?1 AND reserved_at<=unixepoch()-604800",
        [compte],
    )?;
    tx.execute(
        "INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,sender,recipients,
        blind_header,mime,attachments,subject,created_at,automatic)
        VALUES(?1,?2,'absence/'||?2,0,?3,?4,json_array(?5),x'',?6,'[]',?7,unixepoch(),1)",
        params![compte, r.id, id_message, r.de, r.vers, mime, OBJET],
    )?;
    tx.execute("INSERT INTO away_recent(account_id,sender,send_id,reserved_at) VALUES(?1,?2,?3,unixepoch())",
        params![compte,r.vers,r.id])?;
    Ok(true)
}
