use super::{
    ApiError, CompteAuthentifie, Database, Json, Query, State, Value, adresse, invalide, sqlite,
};
use rusqlite::{Connection, named_params};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Sens {
    #[default]
    Tous,
    De,
    A,
}

#[derive(Deserialize)]
pub(super) struct Demande {
    adresse: String,
    #[serde(default)]
    sens: Sens,
    etiquette: Option<String>,
    avant: Option<i64>,
    fil: Option<String>,
}

// La jointure part des adresses indexées. Seuls les messages accessibles à
// la lecture participent au résumé, même pour une adresse aussi en copie.
const FILS: &str = r"
WITH cibles AS (
    SELECT address FROM person_addresses WHERE account_id=:compte
        AND owner=(SELECT owner FROM person_addresses WHERE account_id=:compte AND address=:adresse)
        AND :label IS NULL
    UNION SELECT :adresse WHERE :label IS NULL
    UNION SELECT address FROM person_settings WHERE account_id=:compte AND label=:label
), lettres AS (
    SELECT DISTINCT m.thread_id,m.received_at,m.folder_id,m.uidvalidity,m.uid,m.subject,
        m.sender_address,m.sender_name,m.snippet,m.flags
    FROM cibles c CROSS JOIN person_mail p ON p.account_id=:compte AND p.address=c.address
    CROSS JOIN readable_messages m USING(account_id,folder_id,uidvalidity,uid)
    WHERE (:auteur IS NULL OR p.author=:auteur) AND (:label IS NULL OR p.author=1)
), classes AS (
    SELECT *,count(*) OVER (PARTITION BY thread_id) AS taille,
        row_number() OVER (PARTITION BY thread_id ORDER BY received_at DESC,folder_id DESC,uidvalidity DESC,uid DESC) AS rang
    FROM lettres
)
SELECT thread_id,subject,sender_name,sender_address,snippet,received_at,taille,
    NOT EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\seen')
FROM classes WHERE rang=1 AND (:avant IS NULL OR (received_at,thread_id)<(:avant,:fil))
ORDER BY received_at DESC,thread_id DESC LIMIT 31";

fn liste(db: &Connection, compte: i64, q: Demande) -> rusqlite::Result<Value> {
    let auteur = match q.sens {
        Sens::Tous => None,
        Sens::De => Some(true),
        Sens::A => Some(false),
    };
    let mut fils = db
        .prepare_cached(FILS)?
        .query_map(
            named_params! {
                ":compte":compte,":adresse":q.adresse,":auteur":auteur,":label":q.etiquette,
                ":avant":q.avant,":fil":q.fil,
            },
            |r| {
                Ok(json!({
                    "id":r.get::<_,String>(0)?,"objet":r.get::<_,String>(1)?,
                    "nom":r.get::<_,Option<String>>(2)?,"adresse":r.get::<_,Option<String>>(3)?,
                    "extrait":r.get::<_,String>(4)?,"date":r.get::<_,i64>(5)?,
                    "nombre":r.get::<_,i64>(6)?,"non_lu":r.get::<_,bool>(7)?
                }))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let suite = fils.len() > 30;
    fils.truncate(30);
    Ok(json!({"compte":compte,"fils":fils,"suite":suite}))
}

pub(super) async fn lire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Query(mut q): Query<Demande>,
) -> Result<Json<Value>, ApiError> {
    q.adresse = adresse(&q.adresse)?;
    if q.fil.is_some() != q.avant.is_some() {
        return Err(invalide());
    }
    sqlite(db, move |db| {
        Ok(Json(liste(&*db.reader()?, compte.account_id, q)?))
    })
    .await
}
