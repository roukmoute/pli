use super::*;

/// INBOX du compte d’Alice dans les boîtes de test.
const RECUS: i64 = 1;
/// Dossier Atelier, sans rôle, du compte d’Alice.
const ATELIER: i64 = 2;
/// Envoyés du compte d’Alice, où se classent ses réponses.
const ENVOYES: i64 = 4;
const LUE: bool = true;
const NON_LUE: bool = false;

fn envoyes(db: &Connection) -> rusqlite::Result<usize> {
    db.execute(
        "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext)
         VALUES(?1,(SELECT account_id FROM folders WHERE id=?2),'Sent','sent',
                (SELECT uidvalidity FROM folders WHERE id=?2),10)",
        params![ENVOYES, RECUS],
    )
}

/// Lettre reçue à cette date, lue ou non.
fn recue(
    db: &Connection,
    dossier: i64,
    uid: i64,
    fil: &str,
    date: i64,
    lue: bool,
) -> rusqlite::Result<usize> {
    let flags = if lue { json!([r"\Seen"]) } else { json!([]) };
    lettre(db, dossier, uid, fil, "atelier@recette.test", flags)?;
    dater(db, dossier, uid, date)
}

/// Réponse d’Alice, classée dans Envoyés à cette date.
fn reponse_envoyee(db: &Connection, uid: i64, fil: &str, date: i64) -> rusqlite::Result<usize> {
    lettre(
        db,
        ENVOYES,
        uid,
        fil,
        "alice@recette.test",
        json!([r"\Seen"]),
    )?;
    dater(db, ENVOYES, uid, date)
}

fn dater(db: &Connection, dossier: i64, uid: i64, date: i64) -> rusqlite::Result<usize> {
    db.execute(
        "UPDATE messages SET received_at=?1 WHERE (folder_id,uid)=(?2,?3)",
        params![date, dossier, uid],
    )
}

fn indicateurs(db: &Connection, dossier: i64, uid: i64, flags: Value) -> rusqlite::Result<usize> {
    db.execute(
        "UPDATE messages SET flags=?1 WHERE (folder_id,uid)=(?2,?3)",
        params![flags.to_string(), dossier, uid],
    )
}

/// Fils d’une section, dans l’ordre de la page, avec la date de leur ligne.
fn rangs(page: &Value, section: &str) -> Vec<String> {
    page[section]
        .as_array()
        .into_iter()
        .flatten()
        .map(|fil| format!("{}@{}", fil["id"].as_str().unwrap_or_default(), fil["date"]))
        .collect()
}

#[tokio::test]
async fn un_fil_repondu_en_dernier_passe_en_tete_des_deja_vus_a_la_date_de_la_reponse()
-> Result<(), Error> {
    let app = boite()?;
    let router = app.router();
    {
        let db = app.db.writer()?;
        envoyes(&db)?;
        recue(&db, RECUS, 2, "repondu", 100, NON_LUE)?;
        recue(&db, RECUS, 3, "repondu", 300, LUE)?;
        reponse_envoyee(&db, 2, "repondu", 500)?;
        recue(&db, RECUS, 4, "recent", 400, LUE)?;
        recue(&db, RECUS, 5, "nouveau", 200, NON_LUE)?;
    }
    let page = lire(&router, RECEPTION).await?;
    // La réponse vaut lecture de la lettre plus ancienne, jamais dépliée.
    assert_eq!(rangs(&page, "nouveaux"), ["nouveau@200"]);
    assert_eq!(rangs(&page, "deja_vus"), ["repondu@500", "recent@400"]);
    // La ligne montre la dernière lettre reçue et compte les seules lettres reçues.
    assert_eq!(page["deja_vus"][0]["message"], "1-1-3");
    assert_eq!(page["deja_vus"][0]["nombre_messages"], 2);
    assert_eq!(page["deja_vus"][0]["non_lu"], false);
    // Marqué non lu, le fil n’a plus aucune lettre reçue lue : il revient dans Nouveaux.
    indicateurs(&*app.db.writer()?, RECUS, 3, json!([]))?;
    let page = lire(&router, RECEPTION).await?;
    assert_eq!(rangs(&page, "nouveaux"), ["repondu@500", "nouveau@200"]);
    assert_eq!(rangs(&page, "deja_vus"), ["recent@400"]);
    Ok(())
}

#[tokio::test]
async fn une_lettre_recue_apres_la_reponse_ramene_le_fil_dans_nouveaux_a_sa_date()
-> Result<(), Error> {
    let app = boite()?;
    {
        let db = app.db.writer()?;
        envoyes(&db)?;
        recue(&db, RECUS, 2, "repondu", 300, NON_LUE)?;
        recue(&db, RECUS, 3, "repondu", 400, LUE)?;
        reponse_envoyee(&db, 2, "repondu", 500)?;
        recue(&db, RECUS, 4, "repondu", 700, NON_LUE)?;
    }
    let router = app.router();
    let page = lire(&router, RECEPTION).await?;
    assert_eq!(rangs(&page, "nouveaux"), ["repondu@700"]);
    assert_eq!(page["nouveaux"][0]["message"], "1-1-4");
    // Une fois lue, la lettre arrivée après la réponse laisse le fil dans Déjà vus.
    indicateurs(&*app.db.writer()?, RECUS, 4, json!([r"\Seen"]))?;
    let page = lire(&router, RECEPTION).await?;
    assert_eq!(rangs(&page, "deja_vus"), ["repondu@700"]);
    Ok(())
}

#[tokio::test]
async fn flux_et_justificatifs_suivent_la_reponse_mais_pas_les_dossiers_ni_les_favoris()
-> Result<(), Error> {
    let app = boite()?;
    let router = app.router();
    {
        let db = app.db.writer()?;
        envoyes(&db)?;
        recue(&db, RECUS, 2, "repondu", 100, NON_LUE)?;
        recue(&db, RECUS, 3, "repondu", 300, LUE)?;
        reponse_envoyee(&db, 2, "repondu", 500)?;
        recue(&db, ATELIER, 2, "range", 150, NON_LUE)?;
        reponse_envoyee(&db, 3, "range", 600)?;
    }
    for destination in ["flux", "justificatifs"] {
        app.db.writer()?.execute(
            "UPDATE messages SET own_destination=?1 WHERE folder_id=?2 AND thread_id='repondu'",
            params![destination, RECUS],
        )?;
        let page = lire(&router, &format!("/api/v1/views/{destination}")).await?;
        assert_eq!(rangs(&page, "deja_vus"), ["repondu@500"], "{destination}");
    }
    let atelier = lire(&router, &format!("/api/v1/folders/{ATELIER}/messages")).await?;
    assert_eq!(rangs(&atelier, "nouveaux"), ["range@150"]);
    // Étoilées, la lettre non lue et la lettre lue gardent le fil nouveau dans les Favoris.
    indicateurs(&*app.db.writer()?, RECUS, 2, json!([r"\Flagged"]))?;
    indicateurs(&*app.db.writer()?, RECUS, 3, json!([r"\Seen", r"\Flagged"]))?;
    let favoris = lire(&router, "/api/v1/views/favoris").await?;
    assert_eq!(rangs(&favoris, "nouveaux"), ["repondu@300"]);
    let envoyes = lire(&router, &format!("/api/v1/folders/{ENVOYES}/messages")).await?;
    assert_eq!(rangs(&envoyes, "deja_vus"), ["range@600", "repondu@500"]);
    Ok(())
}

fn en_reception(db: &Connection, fil: &str) -> rusqlite::Result<(i64, bool)> {
    db.query_row(
        "SELECT received_at,unread FROM list_threads WHERE scope='reception' AND item=?1",
        [fil],
        |ligne| Ok((ligne.get(0)?, ligne.get(1)?)),
    )
}

#[test]
fn la_migration_met_a_jour_les_fils_deja_repondus() -> Result<(), Error> {
    let mut db = Connection::open_in_memory()?;
    crate::db::migrer_jusqu_a(&mut db, 46)?;
    db.execute_batch(BOITES_DE_TEST)?;
    envoyes(&db)?;
    recue(&db, RECUS, 2, "repondu", 100, NON_LUE)?;
    recue(&db, RECUS, 3, "repondu", 300, LUE)?;
    reponse_envoyee(&db, 2, "repondu", 500)?;
    recue(&db, RECUS, 4, "seul", 400, NON_LUE)?;
    assert_eq!(en_reception(&db, "repondu")?, (300, true));
    crate::db::migrer_jusqu_a(&mut db, 47)?;
    assert_eq!(en_reception(&db, "repondu")?, (500, false));
    assert_eq!(en_reception(&db, "seul")?, (400, true));
    Ok(())
}
