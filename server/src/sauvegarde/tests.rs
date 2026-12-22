use std::fs;

use rusqlite::params;

use super::{Manifeste, USAGE, commande, nombre_de_fichiers, restaurer, sauvegarder};
use crate::{
    db::Database,
    test_support::{BOITES_DE_TEST, TestApp},
};

const CONTENU: &[u8] = b"Plan du verger, version finale.";

/// Une instance avec ce que seul Pli connaît : un brouillon, un envoi accepté, un
/// expéditeur refusé, une pile, un fichier et deux liens, l’un révoqué, une session et une
/// copie des règles.
fn instance() -> TestApp {
    let app = TestApp::new().unwrap();
    {
        let db = app.db.writer().unwrap();
        db.execute_batch(BOITES_DE_TEST).unwrap();
        db.execute_batch(
            "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
             VALUES(1,'00000000-0000-4000-8000-0000000000d1','alice@recette.test','[]',
                    'Devis du verger','Bonjour','<p>Bonjour</p>');
             INSERT INTO sender_decisions(account_id,address,state) VALUES
                (1,'refuse@exemple.test','refuse'),(1,'accepte@exemple.test','accepte');
             INSERT INTO thread_marks(account_id,thread_id,mark) VALUES
                (1,'1/id/<pile@exemple.test>','repondre_plus_tard');
             INSERT INTO files(account_id,id,kind,name,media_type,size,location,created_at,updated_at)
                VALUES(1,'f1','fichier','plan.txt','text/plain',31,'1/mes-fichiers/f1',1,1);
             INSERT INTO share_links(account_id,id,file_id,file_version,token_hash,created_at,expires_at,revoked_at)
                VALUES(1,'l1','f1',1,zeroblob(32),1,4102444800,NULL),
                      (1,'l2','f1',1,randomblob(32),1,4102444800,2);
             INSERT INTO sessions VALUES(randomblob(32),1,unixepoch()+3600);
             INSERT INTO invitations VALUES('carol@recette.test',randomblob(32),unixepoch()+3600,1);
             INSERT INTO sorting_rules(account_id,mail_hosting_id,encrypted_token,rules,read_at)
                VALUES(1,4242,x'00','[{\"name\":\"Factures\"}]',unixepoch());",
        )
        .unwrap();
    }
    let dossier = app.db.fichiers().join("1/mes-fichiers");
    fs::create_dir_all(&dossier).unwrap();
    fs::write(dossier.join("f1"), CONTENU).unwrap();
    // Un téléchargement provisoire, en cours : il ne fait pas partie de la sauvegarde.
    fs::write(app.db.fichiers().join("1/kdrive-x.part"), b"en cours").unwrap();
    app
}

fn nombre(db: &Database, sql: &str) -> i64 {
    db.reader()
        .unwrap()
        .query_row(sql, [], |l| l.get(0))
        .unwrap()
}

#[test]
fn sauvegarde_a_chaud_puis_restaure_sur_une_instance_vierge() {
    let app = instance();
    let sauvegarde = tempfile::tempdir().unwrap();
    let manifeste = sauvegarder(app.dossier(), sauvegarde.path()).unwrap();
    assert_eq!(manifeste.schema, crate::db::version_courante().unwrap());
    let chemins: Vec<&str> = manifeste
        .fichiers
        .iter()
        .map(|f| f.chemin.as_str())
        .collect();
    assert_eq!(chemins, ["files/1/mes-fichiers/f1"]);
    assert_eq!(manifeste.fichiers[0].taille, CONTENU.len() as u64);
    // Le manifeste écrit est celui que la fonction rend.
    let lu: Manifeste =
        serde_json::from_slice(&fs::read(sauvegarde.path().join("manifeste.json")).unwrap())
            .unwrap();
    assert_eq!(lu, manifeste);

    let vierge = tempfile::tempdir().unwrap();
    let restaure = restaurer(sauvegarde.path(), vierge.path()).unwrap();
    assert_eq!(restaure, manifeste);
    let db = Database::open(vierge.path()).unwrap();
    for (sql, attendu) in [
        (
            "SELECT count(*) FROM drafts WHERE subject='Devis du verger'",
            1,
        ),
        (
            "SELECT count(*) FROM sender_decisions WHERE address='refuse@exemple.test' AND state='refuse'",
            1,
        ),
        (
            "SELECT count(*) FROM thread_marks WHERE mark='repondre_plus_tard'",
            1,
        ),
        (
            "SELECT count(*) FROM share_links WHERE revoked_at IS NOT NULL",
            1,
        ),
        (
            "SELECT count(*) FROM share_links WHERE revoked_at IS NULL",
            1,
        ),
        // Aucune session ne revit, et la copie des règles attend d’être relue.
        ("SELECT count(*) FROM sessions", 0),
        ("SELECT count(*) FROM invitations", 0),
        (
            "SELECT count(*) FROM sorting_rules WHERE rules='[]' AND read_at IS NULL",
            1,
        ),
    ] {
        assert_eq!(nombre(&db, sql), attendu, "{sql}");
    }
    assert_eq!(
        fs::read(db.fichiers().join("1/mes-fichiers/f1")).unwrap(),
        CONTENU
    );
    assert!(!db.fichiers().join("1/kdrive-x.part").exists());
}

#[test]
fn ne_sauvegarde_ni_sans_base_ni_par_dessus_un_dossier_occupe() {
    let app = instance();
    let occupe = tempfile::tempdir().unwrap();
    fs::write(occupe.path().join("autre"), b"x").unwrap();
    let refus = sauvegarder(app.dossier(), occupe.path()).unwrap_err();
    assert!(refus.to_string().contains("n’est pas vide"), "{refus}");
    let sans_base = tempfile::tempdir().unwrap();
    let refus = sauvegarder(sans_base.path(), &sans_base.path().join("vers")).unwrap_err();
    assert!(refus.to_string().contains("Aucune base"), "{refus}");
}

/// Une sauvegarde de l’instance, et le chemin de son manifeste.
fn sauvegarde() -> (TestApp, tempfile::TempDir) {
    let app = instance();
    let dossier = tempfile::tempdir().unwrap();
    sauvegarder(app.dossier(), dossier.path()).unwrap();
    (app, dossier)
}

fn reecrire(dossier: &std::path::Path, modifier: impl FnOnce(&mut Manifeste)) {
    let chemin = dossier.join("manifeste.json");
    let mut manifeste: Manifeste = serde_json::from_slice(&fs::read(&chemin).unwrap()).unwrap();
    modifier(&mut manifeste);
    fs::write(chemin, serde_json::to_vec(&manifeste).unwrap()).unwrap();
}

#[test]
fn refuse_une_instance_qui_a_deja_une_base_ou_des_fichiers() {
    let (app, dossier) = sauvegarde();
    // L’instance sauvegardée n’est pas vierge.
    let refus = restaurer(dossier.path(), app.dossier()).unwrap_err();
    assert!(refus.to_string().contains("instance vierge"), "{refus}");
    let des_fichiers = tempfile::tempdir().unwrap();
    fs::create_dir_all(des_fichiers.path().join("files/1")).unwrap();
    fs::write(des_fichiers.path().join("files/1/x"), b"x").unwrap();
    let refus = restaurer(dossier.path(), des_fichiers.path()).unwrap_err();
    assert!(refus.to_string().contains("instance vierge"), "{refus}");
}

#[test]
fn refuse_un_schema_plus_recent_que_le_programme() {
    let (_app, dossier) = sauvegarde();
    let plus_recent = crate::db::version_courante().unwrap() + 1;
    reecrire(dossier.path(), |m| m.schema = plus_recent);
    let vierge = tempfile::tempdir().unwrap();
    let refus = restaurer(dossier.path(), vierge.path()).unwrap_err();
    assert!(
        refus
            .to_string()
            .contains(&format!("plus récent ({plus_recent})")),
        "{refus}"
    );
    assert!(!vierge.path().join("webmail.db").exists());
}

#[test]
fn refuse_une_sauvegarde_alteree() {
    let (_app, alteree) = sauvegarde();
    fs::write(
        alteree.path().join("files/1/mes-fichiers/f1"),
        b"autre contenu",
    )
    .unwrap();
    let vierge = tempfile::tempdir().unwrap();
    let refus = restaurer(alteree.path(), vierge.path()).unwrap_err();
    assert!(refus.to_string().contains("Sauvegarde altérée"), "{refus}");
    assert!(!vierge.path().join("webmail.db").exists());
}

#[test]
fn refuse_un_manifeste_illisible_inconnu_incomplet_ou_hors_de_la_sauvegarde() {
    let vierge = tempfile::tempdir().unwrap();
    for (modifier, motif) in [
        (
            Box::new(|m: &mut Manifeste| m.format = 2) as Box<dyn FnOnce(&mut Manifeste)>,
            "Format de sauvegarde inconnu",
        ),
        (
            Box::new(|m: &mut Manifeste| m.fichiers[0].chemin = "../dehors".into()),
            "Chemin refusé",
        ),
        (
            Box::new(|m: &mut Manifeste| m.fichiers[0].chemin = "files/absent".into()),
            "Fichier manquant",
        ),
    ] {
        let (_app, dossier) = sauvegarde();
        reecrire(dossier.path(), modifier);
        let refus = restaurer(dossier.path(), vierge.path()).unwrap_err();
        assert!(refus.to_string().contains(motif), "{refus}");
    }
    let (_app, dossier) = sauvegarde();
    fs::write(dossier.path().join("manifeste.json"), b"{").unwrap();
    let refus = restaurer(dossier.path(), vierge.path()).unwrap_err();
    assert!(refus.to_string().contains("illisible"), "{refus}");
}

#[test]
fn une_ligne_garde_ses_valeurs_a_la_restauration() {
    let (_app, dossier) = sauvegarde();
    let vierge = tempfile::tempdir().unwrap();
    restaurer(dossier.path(), vierge.path()).unwrap();
    let db = Database::open(vierge.path()).unwrap();
    let lien: (Vec<u8>, i64) = db
        .reader()
        .unwrap()
        .query_row(
            "SELECT token_hash, expires_at FROM share_links WHERE id='l1'",
            params![],
            |l| Ok((l.get(0)?, l.get(1)?)),
        )
        .unwrap();
    assert_eq!(lien, (vec![0; 32], 4_102_444_800));
}

/// Version du schéma de la base figée.
const FIGEE: u32 = 35;
const BASE_FIGEE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/base-v035.db");

/// Ce que la base figée contient : ce que seul Pli connaissait au schéma 35.
const DONNEES_FIGEES: &str = "
    INSERT INTO server_profiles(id,name,imap_host,imap_port,imap_tls,smtp_host,smtp_port,smtp_tls,domains,active,local_test)
        VALUES(1,'Banc','127.0.0.1',993,'implicit','127.0.0.1',465,'implicit','[]',1,1);
    INSERT INTO users VALUES(1);
    INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x'00');
    INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
        VALUES(1,'00000000-0000-4000-8000-0000000000f1','alice@recette.test','[]',
               'Brouillon figé','Texte figé','<p>Texte figé</p>');
    INSERT INTO sender_decisions(account_id,address,state,destination) VALUES
        (1,'refuse@exemple.test','refuse','reception'),(1,'flux@exemple.test','accepte','flux');
    INSERT INTO thread_marks VALUES(1,'1/id/<fige@exemple.test>','de_cote');
    INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,state,sender,recipients,
                       blind_header,attachments)
        VALUES(1,'e1','00000000-0000-4000-8000-0000000000f2',3,'<envoi-fige@recette.test>',
               'accepte','alice@recette.test','[\"bob@exemple.test\"]',x'','[]');
    INSERT INTO sorting_rules(account_id,mail_hosting_id,encrypted_token) VALUES(1,4242,x'00');";

/// Régénère la base figée, à ne lancer qu’à la main :
/// `PLI_REGENERER_BASE_FIGEE=1 cargo test -p webmail-server -- --ignored genere_la_base_figee`.
/// Sans cette variable, il ne touche à rien : la mutation lance aussi les tests ignorés,
/// pendant que la migration de la base figée la lit.
#[test]
#[ignore = "réécrit server/tests/fixtures/base-v035.db"]
fn genere_la_base_figee() {
    if std::env::var_os("PLI_REGENERER_BASE_FIGEE").is_none() {
        return;
    }
    let _ = fs::remove_file(BASE_FIGEE);
    let mut db = rusqlite::Connection::open(BASE_FIGEE).unwrap();
    crate::db::migrer_jusqu_a(&mut db, FIGEE as usize).unwrap();
    db.execute_batch(DONNEES_FIGEES).unwrap();
    db.execute_batch("VACUUM").unwrap();
}

#[test]
fn migre_la_base_figee_jusqu_au_schema_courant_sans_perte() {
    let dossier = tempfile::tempdir().unwrap();
    let base = dossier.path().join("webmail.db");
    fs::copy(BASE_FIGEE, &base).unwrap();
    let avant: u32 = rusqlite::Connection::open(&base)
        .unwrap()
        .query_row("PRAGMA user_version", [], |l| l.get(0))
        .unwrap();
    assert_eq!(avant, FIGEE);
    let courante = super::version_courante().unwrap();
    assert!(courante > FIGEE);
    assert_eq!(super::migrer(dossier.path()).unwrap(), courante);
    let db = Database::open(dossier.path()).unwrap();
    assert_eq!(nombre(&db, "PRAGMA user_version"), i64::from(courante));
    for (sql, attendu) in [
        (
            "SELECT count(*) FROM drafts WHERE subject='Brouillon figé' AND body_text='Texte figé'",
            1,
        ),
        (
            "SELECT count(*) FROM sender_decisions WHERE address='refuse@exemple.test' AND state='refuse'",
            1,
        ),
        (
            "SELECT count(*) FROM sender_decisions WHERE address='flux@exemple.test' AND destination='flux'",
            1,
        ),
        ("SELECT count(*) FROM thread_marks WHERE mark='de_cote'", 1),
        (
            "SELECT count(*) FROM outbox WHERE message_id='<envoi-fige@recette.test>' AND state='accepte'",
            1,
        ),
        (
            "SELECT count(*) FROM sorting_rules WHERE mail_hosting_id=4242",
            1,
        ),
        // Les migrations suivantes donnent à la boîte son identité par défaut.
        ("SELECT count(*) FROM identities WHERE account_id=1", 1),
    ] {
        assert_eq!(nombre(&db, sql), attendu, "{sql}");
    }
}

#[test]
fn le_schema_courant_est_celui_d_une_instance_neuve() {
    let dossier = tempfile::tempdir().unwrap();
    let db = Database::open(dossier.path()).unwrap();
    assert_eq!(
        nombre(&db, "PRAGMA user_version"),
        i64::from(super::version_courante().unwrap())
    );
}

#[test]
fn les_sous_commandes_sauvegardent_puis_restaurent_et_le_disent() {
    let app = instance();
    let copie = tempfile::tempdir().unwrap();
    let vers = copie.path().join("sauvegarde");
    let arguments = ["backup".to_owned(), vers.display().to_string()];
    let schema = crate::db::version_courante().unwrap();
    assert_eq!(
        commande(&arguments, app.dossier()).unwrap(),
        Some(format!(
            "Sauvegarde du schéma {schema} : la base et 1 fichier dans {}.",
            vers.display()
        ))
    );
    let vierge = tempfile::tempdir().unwrap();
    let arguments = ["restore".to_owned(), vers.display().to_string()];
    assert_eq!(
        commande(&arguments, vierge.path()).unwrap(),
        Some(format!(
            "Restauration du schéma {schema} : la base et 1 fichier dans {}.",
            vierge.path().display()
        ))
    );
    assert_eq!(
        fs::read(vierge.path().join("files/1/mes-fichiers/f1")).unwrap(),
        CONTENU
    );
}

#[test]
fn sans_argument_le_programme_sert_et_une_autre_commande_est_refusee() {
    let dossier = tempfile::tempdir().unwrap();
    assert_eq!(commande(&[], dossier.path()).unwrap(), None);
    for arguments in [
        vec!["backup"],
        vec!["serve", "ailleurs"],
        vec!["restore", "a", "b"],
    ] {
        let arguments: Vec<String> = arguments.into_iter().map(String::from).collect();
        let refus = commande(&arguments, dossier.path()).unwrap_err();
        assert_eq!(refus.to_string(), USAGE, "{arguments:?}");
    }
    // Une commande refusée ne touche pas l’instance.
    assert!(!dossier.path().join("webmail.db").exists());
}

#[test]
fn le_compte_rendu_accorde_le_nombre_de_fichiers() {
    assert_eq!(nombre_de_fichiers(0), "0 fichier");
    assert_eq!(nombre_de_fichiers(1), "1 fichier");
    assert_eq!(nombre_de_fichiers(2), "2 fichiers");
}

#[test]
fn un_fichier_efface_pendant_la_sauvegarde_n_y_figure_pas() {
    let app = instance();
    // Un lien qui ne mène à rien est listé, puis introuvable à la copie : comme un fichier
    // effacé entre la lecture du dossier et sa copie.
    std::os::unix::fs::symlink(
        app.dossier().join("efface"),
        app.db.fichiers().join("1/mes-fichiers/f2"),
    )
    .unwrap();
    let sauvegarde = tempfile::tempdir().unwrap();
    let manifeste = sauvegarder(app.dossier(), sauvegarde.path()).unwrap();
    let chemins: Vec<&str> = manifeste
        .fichiers
        .iter()
        .map(|f| f.chemin.as_str())
        .collect();
    assert_eq!(chemins, ["files/1/mes-fichiers/f1"]);
}
