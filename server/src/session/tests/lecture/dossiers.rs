use tokio::net::TcpListener;

use super::{
    operations::{Banc, banc, messagerie, sans_autre_commande},
    *,
};
use crate::session::tests::folders::status;

const DOSSIERS: &str = "/api/v1/folders";
const ATELIER: i64 = 2;
const DEVIS: i64 = 4;
const VOISIN: i64 = 5;
const CARNET_DE_BOB: i64 = 6;
const INCONNU: i64 = 99;
// Atelier d’Alice contient Devis. Atelier2 partage le début de son nom sans lui appartenir.
const ARBORESCENCE: &str = "UPDATE folders SET delimiter='.';
    INSERT INTO folders(id,account_id,remote_path,delimiter,uidvalidity,uidnext) VALUES
    (4,1,'Atelier.Devis','.',7,1),(5,1,'Atelier2','.',3,1),(6,2,'Carnet','.',1,1);";

async fn arborescence() -> Result<(Banc, TcpListener), Error> {
    let (banc, listener) = banc().await?;
    banc.app.db.writer()?.execute_batch(ARBORESCENCE)?;
    Ok((banc, listener))
}

// La messagerie reçoit la commande puis relit ses dossiers : la boîte de réception d’abord.
fn changement(commande: &str, dossiers: &[(&str, u32)]) -> Dialogue {
    let mut dialogue = login_dialog("OK bienvenue");
    dialogue.push(ok(commande, ""));
    dialogue.push(status("INBOX", 1, 10));
    dialogue.push(ok("CAPABILITY", "* CAPABILITY IMAP4rev1\r\n"));
    let liste: String = std::iter::once("INBOX")
        .chain(dossiers.iter().map(|(nom, _)| *nom))
        .map(|nom| format!("* LIST () \".\" \"{nom}\"\r\n"))
        .collect();
    dialogue.push(ok(r#"LIST "" "*""#, &liste));
    for (nom, generation) in dossiers {
        dialogue.push(status(nom, *generation, 1));
    }
    dialogue
}

async fn modifier(banc: &Banc, dossier: i64, corps: Value) -> Reply {
    let chemin = format!("{DOSSIERS}/{dossier}");
    request(
        &banc.router,
        Method::PATCH,
        &chemin,
        Some(&banc.cookie),
        corps,
    )
    .await
}

// Identifiant et chemin de chaque dossier servi, dans l’ordre de la liste.
fn servis(liste: &Value) -> Vec<(i64, &str)> {
    liste["folders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| (d["id"].as_i64().unwrap(), d["path"].as_str().unwrap()))
        .collect()
}

#[tokio::test]
async fn cree_puis_renomme_un_sous_dossier_sans_changer_son_identifiant() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    banc.app
        .db
        .writer()?
        .execute("UPDATE folders SET delimiter='.'", [])?;
    let creation = changement(
        "CREATE \"Atelier.Devis\"",
        &[("Atelier", 1), ("Atelier.Devis", 7)],
    );
    let renommage = changement(
        "RENAME \"Atelier.Devis\" \"Atelier.Factures d'&AOk-t&AOk-\"",
        &[("Atelier", 1), ("Atelier.Factures d'&AOk-t&AOk-", 7)],
    );
    let (pair, _suivi) = messagerie(listener, vec![creation, renommage]);

    let cree = banc
        .envoyer(DOSSIERS, json!({"nom": " Devis ", "parent": ATELIER}))
        .await;
    assert_eq!(cree.status, StatusCode::OK);
    assert_eq!(
        cree.body["folders"][1],
        json!({"id": DEVIS, "path": "Atelier.Devis", "delimiter": ".", "role": null,
               "hidden": false, "selectable": true})
    );
    assert_eq!(
        servis(&cree.body),
        [(ATELIER, "Atelier"), (DEVIS, "Atelier.Devis"), (1, "INBOX")]
    );
    banc.app.db.writer()?.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,subject,
             received_at,recipients,flags,size,has_attachments,snippet)
         VALUES (1,?1,7,1,'1/devis','Devis',200,'{}','[]',5,0,'')",
        [DEVIS],
    )?;

    let renomme = modifier(
        &banc,
        DEVIS,
        json!({"action": "renommer", "nom": "Factures d'été"}),
    )
    .await;
    assert_eq!(renomme.status, StatusCode::OK);
    // Le dossier garde son identifiant, donc ses lettres.
    assert_eq!(
        servis(&renomme.body),
        [
            (ATELIER, "Atelier"),
            (DEVIS, "Atelier.Factures d'été"),
            (1, "INBOX")
        ]
    );
    assert_eq!(banc.lire(DOSSIERS).await, renomme.body);
    let lettres: i64 = banc.app.db.reader()?.query_row(
        "SELECT count(*) FROM messages WHERE folder_id=?1",
        [DEVIS],
        |r| r.get(0),
    )?;
    assert_eq!(lettres, 1);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn renommer_un_dossier_emmene_ses_sous_dossiers_et_eux_seuls() -> Result<(), Error> {
    let (banc, listener) = arborescence().await?;
    let renommage = changement(
        "RENAME \"Atelier\" \"Bureau\"",
        &[("Atelier2", 3), ("Bureau", 1), ("Bureau.Devis", 7)],
    );
    let racine = changement(
        "CREATE \"Plans\"",
        &[
            ("Atelier2", 3),
            ("Bureau", 1),
            ("Bureau.Devis", 7),
            ("Plans", 8),
        ],
    );
    let (pair, _suivi) = messagerie(listener, vec![renommage, racine]);
    let renomme = modifier(
        &banc,
        ATELIER,
        json!({"action": "renommer", "nom": "Bureau"}),
    )
    .await;
    assert_eq!(renomme.status, StatusCode::OK);
    assert_eq!(
        servis(&renomme.body),
        [
            (VOISIN, "Atelier2"),
            (ATELIER, "Bureau"),
            (DEVIS, "Bureau.Devis"),
            (1, "INBOX")
        ]
    );
    // Sans parent, le dossier est créé à la racine de la boîte.
    let cree = banc.envoyer(DOSSIERS, json!({"nom": "Plans"})).await;
    assert_eq!(cree.status, StatusCode::OK);
    assert_eq!(servis(&cree.body)[4].1, "Plans");
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn deplace_un_dossier_et_ne_croit_que_la_liste_relue() -> Result<(), Error> {
    let (banc, listener) = arborescence().await?;
    let avant = banc.lire(DOSSIERS).await;
    // La messagerie acquitte ce déplacement sans l’appliquer.
    let ignore = changement(
        "RENAME \"Atelier.Devis\" \"Devis\"",
        &[("Atelier", 1), ("Atelier.Devis", 7), ("Atelier2", 3)],
    );
    let applique = changement(
        "RENAME \"Atelier.Devis\" \"Atelier2.Devis\"",
        &[("Atelier", 1), ("Atelier2", 3), ("Atelier2.Devis", 7)],
    );
    let (pair, _suivi) = messagerie(listener, vec![ignore, applique]);

    let refuse = modifier(&banc, DEVIS, json!({"action": "deplacer"})).await;
    assert_eq!(refuse.status, StatusCode::CONFLICT);
    assert_eq!(refuse.body["code"], "dossier_refuse");
    assert_eq!(banc.lire(DOSSIERS).await, avant);

    let deplace = modifier(
        &banc,
        DEVIS,
        json!({"action": "deplacer", "parent": VOISIN}),
    )
    .await;
    assert_eq!(deplace.status, StatusCode::OK);
    assert_eq!(
        servis(&deplace.body),
        [
            (ATELIER, "Atelier"),
            (VOISIN, "Atelier2"),
            (DEVIS, "Atelier2.Devis"),
            (1, "INBOX")
        ]
    );
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn refuse_un_changement_impossible_sans_solliciter_la_messagerie() -> Result<(), Error> {
    let (banc, listener) = arborescence().await?;
    banc.app.db.writer()?.execute_batch(
        "INSERT INTO folders(id,account_id,remote_path,delimiter,uidvalidity,uidnext)
             VALUES (7,1,'Atelier.Plans','.',4,1),(8,1,'Classement','.',5,1);
         INSERT INTO archive_choices VALUES (1,8);",
    )?;
    let avant = banc.lire(DOSSIERS).await;
    let (pair, _suivi) = messagerie(listener, Vec::new());
    let renommer = |nom: &str| json!({"action": "renommer", "nom": nom});
    let deplacer = |parent: i64| json!({"action": "deplacer", "parent": parent});

    for (corps, statut, code) in [
        (
            json!({"nom": "", "parent": ATELIER}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "nom_invalide",
        ),
        (
            json!({"nom": "a.b", "parent": ATELIER}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "nom_invalide",
        ),
        (
            json!({"nom": "Devis", "parent": ATELIER}),
            StatusCode::CONFLICT,
            "dossier_existant",
        ),
        (
            json!({"nom": "Neuf", "parent": INCONNU}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent_invalide",
        ),
        (
            json!({"nom": "Neuf", "parent": CARNET_DE_BOB}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent_invalide",
        ),
        (
            json!({"parent": ATELIER}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "dossier_invalide",
        ),
    ] {
        let reponse = banc.envoyer(DOSSIERS, corps.clone()).await;
        assert_eq!(
            (reponse.status, &reponse.body["code"]),
            (statut, &json!(code)),
            "{corps}"
        );
    }

    for (dossier, corps, statut, code) in [
        (
            INCONNU,
            renommer("X"),
            StatusCode::NOT_FOUND,
            "dossier_introuvable",
        ),
        (
            CARNET_DE_BOB,
            renommer("X"),
            StatusCode::NOT_FOUND,
            "dossier_introuvable",
        ),
        // La boîte de réception et le dossier choisi pour les archives sont des dossiers à rôle.
        (
            1,
            renommer("Courrier"),
            StatusCode::CONFLICT,
            "dossier_reserve",
        ),
        (
            1,
            json!({"action": "masquer"}),
            StatusCode::CONFLICT,
            "dossier_reserve",
        ),
        (
            8,
            renommer("Rangement"),
            StatusCode::CONFLICT,
            "dossier_reserve",
        ),
        (
            ATELIER,
            renommer("Jo%ker"),
            StatusCode::UNPROCESSABLE_ENTITY,
            "nom_invalide",
        ),
        (
            DEVIS,
            renommer("Plans"),
            StatusCode::CONFLICT,
            "dossier_existant",
        ),
        // Ni sous lui-même, ni sous l’un de ses sous-dossiers, ni chez un autre compte.
        (
            ATELIER,
            deplacer(ATELIER),
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent_invalide",
        ),
        (
            ATELIER,
            deplacer(DEVIS),
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent_invalide",
        ),
        (
            ATELIER,
            deplacer(INCONNU),
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent_invalide",
        ),
        (
            ATELIER,
            deplacer(CARNET_DE_BOB),
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent_invalide",
        ),
        (
            ATELIER,
            json!({"action": "detruire"}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "dossier_invalide",
        ),
    ] {
        let reponse = modifier(&banc, dossier, corps.clone()).await;
        assert_eq!(
            (reponse.status, &reponse.body["code"]),
            (statut, &json!(code)),
            "{dossier} {corps}"
        );
    }

    // Déjà nommé ou rangé ainsi : la liste revient telle quelle.
    for (dossier, corps) in [
        (DEVIS, renommer("Devis")),
        (DEVIS, deplacer(ATELIER)),
        (ATELIER, json!({"action": "deplacer"})),
    ] {
        let reponse = modifier(&banc, dossier, corps.clone()).await;
        assert_eq!(reponse.status, StatusCode::OK, "{dossier} {corps}");
        assert_eq!(reponse.body, avant);
    }
    assert_eq!(banc.lire(DOSSIERS).await, avant);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn rend_le_refus_ou_la_panne_de_la_messagerie() -> Result<(), Error> {
    let (banc, listener) = arborescence().await?;
    let avant = banc.lire(DOSSIERS).await;
    let mut refus = login_dialog("OK bienvenue");
    refus.push((
        "CREATE \"Atelier.Plans\"".into(),
        "{tag} NO refus\r\n".into(),
    ));
    let panne = login_dialog("NO [UNAVAILABLE] hors service");
    let (pair, _suivi) = messagerie(listener, vec![refus, panne]);
    let creer = || banc.envoyer(DOSSIERS, json!({"nom": "Plans", "parent": ATELIER}));

    let refuse = creer().await;
    assert_eq!(refuse.status, StatusCode::CONFLICT);
    assert_eq!(refuse.body["code"], "dossier_refuse");
    let indisponible = creer().await;
    assert_eq!(indisponible.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(indisponible.body["code"], "messagerie_indisponible");
    assert_eq!(banc.lire(DOSSIERS).await, avant);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn masque_puis_reaffiche_un_dossier_sans_solliciter_la_messagerie() -> Result<(), Error> {
    let (banc, listener) = arborescence().await?;
    let creation = changement(
        "CREATE \"Plans\"",
        &[
            ("Atelier", 1),
            ("Atelier.Devis", 7),
            ("Atelier2", 3),
            ("Plans", 8),
        ],
    );
    let (pair, suivi) = messagerie(listener, vec![creation]);
    let masques = |liste: &Value| -> Vec<i64> {
        liste["folders"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|d| d["hidden"] == true)
            .map(|d| d["id"].as_i64().unwrap())
            .collect()
    };

    let masque = modifier(&banc, DEVIS, json!({"action": "masquer"})).await;
    assert_eq!(masque.status, StatusCode::OK);
    assert_eq!(masques(&masque.body), [DEVIS]);
    assert_eq!(masques(&banc.lire(DOSSIERS).await), [DEVIS]);
    // Le réglage appartient au seul dossier demandé.
    let autre = modifier(&banc, CARNET_DE_BOB, json!({"action": "masquer"})).await;
    assert_eq!(autre.status, StatusCode::NOT_FOUND);
    let dossiers_masques: i64 =
        banc.app
            .db
            .reader()?
            .query_row("SELECT count(*) FROM folders WHERE hidden", [], |r| {
                r.get(0)
            })?;
    assert_eq!(dossiers_masques, 1);
    assert!(suivi.is_empty());

    // Une relecture des dossiers chez l’hébergeur garde le réglage.
    let cree = banc.envoyer(DOSSIERS, json!({"nom": "Plans"})).await;
    assert_eq!(masques(&cree.body), [DEVIS]);
    let affiche = modifier(&banc, DEVIS, json!({"action": "afficher"})).await;
    assert_eq!(affiche.status, StatusCode::OK);
    assert!(masques(&affiche.body).is_empty());
    sans_autre_commande(pair).await
}
