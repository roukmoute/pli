use std::fs;

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rusqlite::params;

use super::{
    brouillons::{chemin, messagerie},
    operations::{Banc, banc, sans_autre_commande},
    *,
};

const A: &str = "0190a1b2-0000-7000-8000-0000000000a5";
const B: &str = "0190a1b2-0000-7000-8000-0000000000b5";
const P: &str = "0190a1b2-0000-7000-8000-0000000000c1";
const Q: &str = "0190a1b2-0000-7000-8000-0000000000c2";
const NOM: &str = "plan d’été.pdf";
const LIMITE: u64 = 26_214_400;
// Taille et position d’un premier morceau dont le fichier dépasse la limite d’un octet.
const TROP: (u64, u64) = (LIMITE + 1, 0);

fn vide(version: u32) -> Value {
    json!({
        "version_attendue": version,
        "destinataires": {"to": [], "cc": [], "bcc": []},
        "objet": "Plan", "texte": "Bonjour", "html": "<p>Bonjour</p>",
    })
}

// En-têtes d’un morceau : la pièce, son nom encodé, son type, sa taille et la position.
fn declaration(piece: &str, taille: u64, position: u64) -> Vec<(&'static str, String)> {
    vec![
        ("x-pli-piece", piece.to_owned()),
        (
            "x-pli-nom",
            utf8_percent_encode(NOM, NON_ALPHANUMERIC).to_string(),
        ),
        ("content-type", "application/pdf".to_owned()),
        ("x-pli-taille", taille.to_string()),
        ("x-pli-position", position.to_string()),
    ]
}

async fn envoyer(
    routeur: &Router,
    cookie: Option<&str>,
    brouillon: &str,
    entetes: &[(&'static str, String)],
    octets: &[u8],
) -> Reply {
    let mut requete = Request::builder()
        .uri(format!("{}/attachments", chemin(brouillon)))
        .method(Method::POST);
    if let Some(cookie) = cookie {
        requete = requete.header(COOKIE, cookie);
    }
    for (nom, valeur) in entetes {
        requete = requete.header(*nom, valeur);
    }
    let reponse = routeur
        .clone()
        .oneshot(requete.body(Body::from(octets.to_vec())).unwrap())
        .await
        .unwrap();
    let status = reponse.status();
    let corps = to_bytes(reponse.into_body(), 4096).await.unwrap();
    Reply {
        status,
        body: serde_json::from_slice(&corps).unwrap_or(Value::Null),
        cookie: None,
    }
}

impl Banc {
    async fn morceau(
        &self,
        brouillon: &str,
        piece: &str,
        etendue: (u64, u64),
        octets: &[u8],
    ) -> Reply {
        let (taille, position) = etendue;
        envoyer(
            &self.router,
            Some(&self.cookie),
            brouillon,
            &declaration(piece, taille, position),
            octets,
        )
        .await
    }

    async fn retirer(&self, cookie: Option<&str>, brouillon: &str, piece: &str) -> Reply {
        let url = format!("{}/attachments/{piece}", chemin(brouillon));
        request(&self.router, Method::DELETE, &url, cookie, Value::Null).await
    }

    async fn pieces(&self, brouillon: &str) -> Value {
        self.lire(&chemin(brouillon)).await["pieces"].clone()
    }

    // Octets écrits pour la pièce, ou rien si son fichier n’existe pas.
    fn fichier(&self, compte: &str, piece: &str) -> Option<Vec<u8>> {
        fs::read(self.app.db.fichiers().join(compte).join(piece)).ok()
    }
}

fn piece(id: &str, taille: u64, recu: u64, etat: &str) -> Value {
    json!({
        "id": id, "nom": NOM, "type": "application/pdf",
        "taille": taille, "recu": recu, "etat": etat,
    })
}

#[tokio::test]
async fn recoit_une_piece_par_morceaux_et_reprend_ou_elle_s_est_arretee() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    assert_eq!(banc.enregistrer(A, vide(0)).await.status, StatusCode::OK);
    assert_eq!(banc.pieces(A).await, json!([]));

    // Le premier morceau d’une pièce de dix octets part de la position 0.
    let premier = (10, 0);
    let debut = banc.morceau(A, P, premier, b"01234").await;
    assert_eq!(debut.status, StatusCode::OK);
    assert_eq!(debut.body, piece(P, 10, 5, "en_cours"));
    assert_eq!(banc.pieces(A).await, json!([piece(P, 10, 5, "en_cours")]));
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"01234"[..]));

    // Un morceau qui ne suit pas est refusé : la réponse dit d’où reprendre.
    let decale = banc.morceau(A, P, (10, 7), b"789").await;
    assert_eq!(decale.status, StatusCode::CONFLICT);
    assert_eq!(decale.body["code"], "position_inattendue");
    assert_eq!(decale.body["piece"], piece(P, 10, 5, "en_cours"));
    // Un morceau qui dépasserait la taille déclarée n’est pas écrit.
    let deborde = banc.morceau(A, P, (10, 5), b"567890").await;
    assert_eq!(deborde.status, StatusCode::BAD_REQUEST);
    assert_eq!(deborde.body["code"], "piece_invalide");
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"01234"[..]));

    // À la position 0, la pièce recommence.
    let repris = banc.morceau(A, P, premier, b"abc").await;
    assert_eq!(repris.body, piece(P, 10, 3, "en_cours"));
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"abc"[..]));
    let suite = banc.morceau(A, P, (10, 3), b"defg").await;
    assert_eq!(suite.body, piece(P, 10, 7, "en_cours"));
    let fin = banc.morceau(A, P, (10, 7), b"hij").await;
    assert_eq!(fin.status, StatusCode::OK);
    assert_eq!(fin.body, piece(P, 10, 10, "complete"));
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"abcdefghij"[..]));
    // Une pièce complète ne se récrit pas : un morceau arrivé en retard n’y change rien.
    let tardif = banc.morceau(A, P, premier, b"xyz").await;
    assert_eq!(tardif.status, StatusCode::CONFLICT);
    assert_eq!(tardif.body["piece"], piece(P, 10, 10, "complete"));
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"abcdefghij"[..]));

    // Un fichier vide est joint dès sa déclaration.
    let vide_ = banc.morceau(A, Q, (0, 0), b"").await;
    assert_eq!(vide_.body, piece(Q, 0, 0, "complete"));
    assert_eq!(banc.fichier("1", Q).as_deref(), Some(&b""[..]));
    // L’enregistrement du brouillon garde ses pièces, dans l’ordre où elles ont été jointes.
    let enregistre = banc.enregistrer(A, vide(1)).await;
    assert_eq!(enregistre.body["version"], 2);
    assert_eq!(
        enregistre.body["pieces"],
        json!([piece(P, 10, 10, "complete"), piece(Q, 0, 0, "complete")])
    );
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn un_fichier_raccourci_par_une_coupure_reprend_a_sa_longueur() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    banc.enregistrer(A, vide(0)).await;
    banc.morceau(A, P, (9, 0), b"012345").await;
    // Le serveur s’est arrêté avant d’avoir écrit tout ce qu’il avait compté.
    fs::write(banc.app.db.fichiers().join("1").join(P), b"01")?;
    let decale = banc.morceau(A, P, (9, 6), b"678").await;
    assert_eq!(decale.status, StatusCode::CONFLICT);
    assert_eq!(decale.body["piece"], piece(P, 9, 2, "en_cours"));
    assert_eq!(banc.pieces(A).await, json!([piece(P, 9, 2, "en_cours")]));
    let repris = banc.morceau(A, P, (9, 2), b"2345678").await;
    assert_eq!(repris.body, piece(P, 9, 9, "complete"));
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"012345678"[..]));
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn refuse_un_fichier_trop_gros_ou_mal_declare_sans_rien_garder() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    banc.enregistrer(A, vide(0)).await;
    // La réponse donne la taille autorisée.
    let trop = banc.morceau(A, P, TROP, b"0").await;
    assert_eq!(trop.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(trop.body["code"], "piece_trop_grosse");
    assert_eq!(trop.body["taille_max"], LIMITE);
    assert_eq!(banc.fichier("1", P), None);

    let modele = declaration(P, 4, 0);
    let avec = |nom: &str, valeur: &str| -> Vec<(&'static str, String)> {
        modele
            .iter()
            .map(|(cle, origine)| {
                let choisie = if *cle == nom { valeur } else { origine };
                (*cle, choisie.to_owned())
            })
            .collect()
    };
    let sans = |nom: &str| -> Vec<(&'static str, String)> {
        modele
            .iter()
            .filter(|(cle, _)| *cle != nom)
            .cloned()
            .collect()
    };
    let long = "a".repeat(256);
    let media_long = format!("application/{}", "a".repeat(116));
    let mut refusees = vec![
        avec("x-pli-piece", "piece"),
        avec("x-pli-nom", ""),
        avec("x-pli-nom", "plan%0A.pdf"),
        avec("x-pli-nom", "plan%FF.pdf"),
        avec("x-pli-nom", &long),
        avec("content-type", "pdf"),
        avec("content-type", &media_long),
        avec("content-type", "application/pdf\tx"),
        avec("x-pli-taille", "quatre"),
        avec("x-pli-taille", "-4"),
        avec("x-pli-position", ""),
    ];
    for (cle, _) in &modele {
        // Un seul en-tête manque : les quatre autres sont bien là.
        assert_eq!(sans(cle).len(), 4, "{cle}");
        refusees.push(sans(cle));
    }
    for entetes in refusees {
        let refusee = envoyer(&banc.router, Some(&banc.cookie), A, &entetes, b"0123").await;
        assert_eq!(refusee.status, StatusCode::BAD_REQUEST, "{entetes:?}");
        assert_eq!(refusee.body["code"], "piece_invalide", "{entetes:?}");
    }
    // Sans brouillon ou sans session, rien n’est reçu.
    let inconnu = envoyer(&banc.router, Some(&banc.cookie), B, &modele, b"0123").await;
    assert_eq!(inconnu.status, StatusCode::NOT_FOUND);
    assert_eq!(inconnu.body["code"], "brouillon_introuvable");
    let anonyme = envoyer(&banc.router, None, A, &modele, b"0123").await;
    assert_eq!(anonyme.status, StatusCode::UNAUTHORIZED);
    assert_eq!(banc.pieces(A).await, json!([]));
    assert_eq!(banc.fichier("1", P), None);

    // Aux bornes exactes, la pièce est acceptée.
    let nom = "é".repeat(255);
    let media = format!("application/{}", "a".repeat(115));
    let mut pleine = avec(
        "x-pli-nom",
        &utf8_percent_encode(&nom, NON_ALPHANUMERIC).to_string(),
    );
    pleine.retain(|(cle, _)| *cle != "content-type" && *cle != "x-pli-taille");
    pleine.push(("content-type", media.clone()));
    pleine.push(("x-pli-taille", LIMITE.to_string()));
    let acceptee = envoyer(&banc.router, Some(&banc.cookie), A, &pleine, b"0123").await;
    assert_eq!(acceptee.status, StatusCode::OK);
    assert_eq!(
        acceptee.body,
        json!({"id": P, "nom": nom, "type": media, "taille": LIMITE, "recu": 4, "etat": "en_cours"})
    );
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn garde_les_pieces_d_un_compte_et_d_un_brouillon_hors_de_portee_des_autres()
-> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    banc.enregistrer(A, vide(0)).await;
    banc.enregistrer(B, vide(0)).await;
    banc.morceau(A, P, (10, 0), b"alice").await;

    // Bob n’ajoute rien au brouillon d’Alice et ne retire pas sa pièce.
    let bob = banc.bob()?;
    let modele = declaration(P, 10, 5);
    let intrus = envoyer(&banc.router, Some(&bob), A, &modele, b"bobby").await;
    assert_eq!(intrus.status, StatusCode::NOT_FOUND);
    assert_eq!(
        banc.retirer(Some(&bob), A, P).await.status,
        StatusCode::NOT_FOUND
    );
    // Le même identifiant désigne, chez Bob, son propre brouillon et sa propre pièce.
    let sien = request(&banc.router, Method::PUT, &chemin(A), Some(&bob), vide(0)).await;
    assert_eq!(sien.status, StatusCode::OK);
    let de_bob = envoyer(&banc.router, Some(&bob), A, &declaration(P, 3, 0), b"bob").await;
    assert_eq!(de_bob.status, StatusCode::OK);
    assert_eq!(banc.fichier("2", P).as_deref(), Some(&b"bob"[..]));
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"alice"[..]));
    assert_eq!(banc.pieces(A).await, json!([piece(P, 10, 5, "en_cours")]));

    // Une pièce n’appartient qu’à son brouillon : un autre ne la reçoit ni ne la retire.
    let ailleurs = banc.morceau(B, P, (10, 5), b"suite").await;
    assert_eq!(ailleurs.status, StatusCode::NOT_FOUND);
    assert_eq!(
        banc.retirer(Some(&banc.cookie), B, P).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(banc.pieces(B).await, json!([]));
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"alice"[..]));
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn retire_une_piece_puis_celles_d_un_brouillon_abandonne() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    banc.enregistrer(A, vide(0)).await;
    banc.enregistrer(B, vide(0)).await;
    banc.morceau(A, P, (3, 0), b"abc").await;
    banc.morceau(A, Q, (9, 0), b"abc").await;
    let gardee = "0190a1b2-0000-7000-8000-0000000000c3";
    banc.morceau(B, gardee, (3, 0), b"xyz").await;

    assert_eq!(
        banc.retirer(None, A, P).await.status,
        StatusCode::UNAUTHORIZED
    );
    let retiree = banc.retirer(Some(&banc.cookie), A, P).await;
    assert_eq!(retiree.status, StatusCode::NO_CONTENT);
    assert_eq!(banc.fichier("1", P), None);
    assert_eq!(banc.pieces(A).await, json!([piece(Q, 9, 3, "en_cours")]));
    let absente = banc.retirer(Some(&banc.cookie), A, P).await;
    assert_eq!(absente.status, StatusCode::NOT_FOUND);
    assert_eq!(absente.body["code"], "piece_introuvable");

    // Abandonner le brouillon retire ses fichiers, pas ceux d’un autre brouillon.
    let abandon = request(
        &banc.router,
        Method::DELETE,
        &chemin(A),
        Some(&banc.cookie),
        Value::Null,
    )
    .await;
    assert_eq!(abandon.status, StatusCode::NO_CONTENT);
    assert_eq!(banc.fichier("1", Q), None);
    assert_eq!(banc.fichier("1", gardee).as_deref(), Some(&b"xyz"[..]));
    let restantes: Vec<String> = banc
        .app
        .db
        .reader()?
        .prepare("SELECT id FROM draft_attachments")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    assert_eq!(restantes, [gardee]);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn un_conflit_conserve_deux_brouillons_et_leurs_pieces_independantes() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    assert_eq!(banc.enregistrer(A, vide(0)).await.status, StatusCode::OK);
    assert_eq!(
        banc.morceau(A, P, (5, 0), b"plan!").await.status,
        StatusCode::OK
    );
    assert_eq!(
        banc.morceau(A, Q, (5, 0), b"de").await.status,
        StatusCode::OK
    );
    let mut demande = vide(0);
    demande["conflit_de"] = json!(A);
    demande["objet"] = json!("Autre texte");
    let copie = banc.enregistrer(B, demande.clone()).await;
    assert_eq!(copie.status, StatusCode::OK);
    assert_eq!(copie.body["conflit_de"], A);
    let complete = copie.body["pieces"][0]["id"].as_str().unwrap();
    let partielle = copie.body["pieces"][1]["id"].as_str().unwrap();
    assert_ne!(complete, P);
    assert_ne!(partielle, Q);
    assert_eq!(banc.fichier("1", complete).as_deref(), Some(&b"plan!"[..]));
    assert_eq!(
        banc.morceau(B, partielle, (5, 2), b"but").await.status,
        StatusCode::OK
    );
    assert_eq!(banc.fichier("1", partielle).as_deref(), Some(&b"debut"[..]));
    assert_eq!(banc.fichier("1", Q).as_deref(), Some(&b"de"[..]));
    assert_eq!(
        banc.retirer(Some(&banc.cookie), A, P).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(banc.fichier("1", complete).as_deref(), Some(&b"plan!"[..]));
    assert_eq!(
        banc.enregistrer(B, demande.clone()).await.body["version"],
        1
    );
    demande["objet"] = json!("Écrasement");
    assert_eq!(
        banc.enregistrer(B, demande.clone()).await.status,
        StatusCode::CONFLICT
    );
    assert_eq!(banc.lire(&chemin(B)).await["objet"], "Autre texte");
    for source in [B, "invalide"] {
        demande["conflit_de"] = json!(source);
        assert_eq!(
            banc.enregistrer(B, demande.clone()).await.status,
            StatusCode::BAD_REQUEST
        );
    }
    demande["conflit_de"] = json!(A);
    demande["version_attendue"] = json!(1);
    assert_eq!(
        banc.enregistrer(B, demande).await.status,
        StatusCode::BAD_REQUEST
    );
    pair.abort();
    Ok(())
}

// Requête dont la réponse est lue en octets, avec ses en-têtes.
async fn relire(
    banc: &Banc,
    cookie: Option<&str>,
    brouillon: &str,
    piece: &str,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut requete = Request::builder()
        .uri(format!("{}/attachments/{piece}", chemin(brouillon)))
        .method(Method::GET);
    if let Some(cookie) = cookie {
        requete = requete.header(COOKIE, cookie);
    }
    let reponse = banc
        .router
        .clone()
        .oneshot(requete.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let (statut, entetes) = (reponse.status(), reponse.headers().clone());
    let corps = to_bytes(reponse.into_body(), 4096).await.unwrap().to_vec();
    (statut, entetes, corps)
}

#[tokio::test]
async fn relit_une_piece_complete_sans_rendu_possible_et_seulement_la_sienne() -> Result<(), Error>
{
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    banc.enregistrer(A, vide(0)).await;
    banc.enregistrer(B, vide(0)).await;
    banc.morceau(A, P, (5, 0), b"alice").await;
    banc.morceau(A, Q, (10, 0), b"debut").await;
    let (statut, entetes, corps) = relire(&banc, Some(&banc.cookie), A, P).await;
    assert_eq!((statut, corps.as_slice()), (StatusCode::OK, &b"alice"[..]));
    for (nom, valeur) in [
        ("content-type", "application/octet-stream"),
        ("content-disposition", "attachment"),
        ("x-content-type-options", "nosniff"),
        ("content-security-policy", "default-src 'none'; sandbox"),
    ] {
        assert_eq!(entetes.get(nom).and_then(|v| v.to_str().ok()), Some(valeur));
    }
    // Une pièce incomplète, absente, d’un autre brouillon ou d’un autre compte ne se relit pas.
    let bob = banc.bob()?;
    for (cookie, brouillon, piece) in [
        (Some(banc.cookie.as_str()), A, Q),
        (Some(banc.cookie.as_str()), A, "inconnue"),
        (Some(banc.cookie.as_str()), B, P),
        (Some(bob.as_str()), A, P),
    ] {
        let (statut, _, corps) = relire(&banc, cookie, brouillon, piece).await;
        assert_eq!(statut, StatusCode::NOT_FOUND);
        assert!(!corps.starts_with(b"alice"));
    }
    assert_eq!(relire(&banc, None, A, P).await.0, StatusCode::UNAUTHORIZED);
    sans_autre_commande(pair).await
}

/// Quota par défaut d’un compte, en octets.
const QUOTA: u64 = 1024 * 1024 * 1024;

impl Banc {
    /// Range dans « Mes fichiers » d’Alice un fichier de cette taille ; ses octets ne sont
    /// écrits que s’ils sont donnés.
    fn ranger(&self, id: &str, nom: &str, taille: u64, octets: Option<&[u8]>) -> Result<(), Error> {
        let emplacement = format!("1/mes-fichiers/{id}");
        self.app.db.writer()?.execute(
            "INSERT INTO files(account_id,id,kind,name,media_type,size,location,created_at,updated_at)
             VALUES(1,?1,'fichier',?2,'text/plain',?3,?4,0,0)",
            params![id, nom, i64::try_from(taille)?, emplacement],
        )?;
        if let Some(octets) = octets {
            let chemin = self.app.db.fichiers().join(&emplacement);
            fs::create_dir_all(chemin.parent().unwrap())?;
            fs::write(chemin, octets)?;
        }
        Ok(())
    }

    async fn copier(&self, brouillon: &str, corps: Value) -> Reply {
        let url = format!("{}/attachments/copy", chemin(brouillon));
        request(&self.router, Method::POST, &url, Some(&self.cookie), corps).await
    }
}

#[tokio::test]
async fn refuse_une_piece_au_dela_du_quota_en_gardant_le_brouillon() -> Result<(), Error> {
    let (banc, _listener) = banc().await?;
    assert_eq!(banc.enregistrer(A, vide(0)).await.status, StatusCode::OK);
    // « Mes fichiers » occupe tout le quota sauf cinq octets.
    banc.ranger("plein", "archive.zip", QUOTA - 5, None)?;
    let refus = banc.morceau(A, P, (10, 0), b"01234").await;
    assert_eq!(refus.status, StatusCode::INSUFFICIENT_STORAGE);
    assert_eq!(refus.body["code"], "quota_depasse");
    assert_eq!(
        (
            refus.body["necessaire"].as_u64(),
            refus.body["libre"].as_u64()
        ),
        (Some(10), Some(5))
    );
    // Rien n’est joint, et le brouillon reste tel qu’il était, texte et version compris.
    assert_eq!(banc.fichier("1", P), None);
    let brouillon = banc.lire(&chemin(A)).await;
    assert_eq!(brouillon["pieces"], json!([]));
    assert_eq!(
        (brouillon["texte"].as_str(), brouillon["version"].as_i64()),
        (Some("Bonjour"), Some(1))
    );
    // Tout juste à la limite, la pièce passe ; ses morceaux suivants n’y sont plus soumis.
    let juste = banc.morceau(A, Q, (5, 0), b"012").await;
    assert_eq!(juste.body, piece(Q, 5, 3, "en_cours"));
    let fin = banc.morceau(A, Q, (5, 3), b"34").await;
    assert_eq!(fin.body, piece(Q, 5, 5, "complete"));
    Ok(())
}

#[tokio::test]
async fn joint_une_copie_figee_d_un_fichier_de_mes_fichiers() -> Result<(), Error> {
    let (banc, _listener) = banc().await?;
    assert_eq!(banc.enregistrer(A, vide(0)).await.status, StatusCode::OK);
    banc.ranger("f1", "devis.txt", 13, Some(b"devis initial"))?;
    let copie = banc.copier(A, json!({"piece": P, "fichier": "f1"})).await;
    assert_eq!(copie.status, StatusCode::CREATED);
    assert_eq!(
        copie.body,
        json!({"id": P, "nom": "devis.txt", "type": "text/plain",
               "taille": 13, "recu": 13, "etat": "complete"})
    );
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"devis initial"[..]));
    // Renommer puis supprimer l’original ne change rien à la pièce jointe.
    banc.app.db.writer()?.execute_batch(
        "UPDATE files SET name='devis renommé.txt' WHERE id='f1'; DELETE FROM files WHERE id='f1'",
    )?;
    fs::remove_file(banc.app.db.fichiers().join("1/mes-fichiers/f1"))?;
    let pieces = banc.pieces(A).await;
    assert_eq!(
        (pieces[0]["nom"].as_str(), pieces[0]["etat"].as_str()),
        (Some("devis.txt"), Some("complete"))
    );
    assert_eq!(banc.fichier("1", P).as_deref(), Some(&b"devis initial"[..]));
    Ok(())
}

#[tokio::test]
async fn joint_en_copie_un_fichier_juste_a_la_limite_des_pieces() -> Result<(), Error> {
    let (banc, _listener) = banc().await?;
    assert_eq!(banc.enregistrer(A, vide(0)).await.status, StatusCode::OK);
    let octets = vec![7u8; usize::try_from(LIMITE)?];
    banc.ranger("juste", "juste.bin", LIMITE, Some(&octets))?;
    let copie = banc
        .copier(A, json!({"piece": P, "fichier": "juste"}))
        .await;
    assert_eq!(
        (copie.status, copie.body["taille"].as_u64()),
        (StatusCode::CREATED, Some(LIMITE))
    );
    Ok(())
}

#[tokio::test]
async fn refuse_une_copie_impossible_sans_rien_joindre() -> Result<(), Error> {
    let (banc, _listener) = banc().await?;
    assert_eq!(banc.enregistrer(A, vide(0)).await.status, StatusCode::OK);
    banc.ranger("f1", "devis.txt", 5, Some(b"devis"))?;
    assert_eq!(
        banc.copier(A, json!({"piece": P, "fichier": "f1"}))
            .await
            .status,
        StatusCode::CREATED
    );
    banc.ranger("gros", "film.mkv", LIMITE + 1, None)?;
    // Le fichier de Bob reste hors de portée d’Alice.
    banc.app.db.writer()?.execute(
        "INSERT INTO files(account_id,id,kind,name,media_type,size,location,created_at,updated_at)
         VALUES(2,'bob','fichier','bob.txt','text/plain',3,'2/mes-fichiers/bob',0,0)",
        [],
    )?;
    for (brouillon, corps, statut, code) in [
        (
            A,
            json!({"piece": Q, "fichier": "inconnu"}),
            StatusCode::NOT_FOUND,
            "fichier_introuvable",
        ),
        (
            A,
            json!({"piece": Q, "fichier": "bob"}),
            StatusCode::NOT_FOUND,
            "fichier_introuvable",
        ),
        (
            A,
            json!({"piece": P, "fichier": "f1"}),
            StatusCode::NOT_FOUND,
            "brouillon_introuvable",
        ),
        (
            B,
            json!({"piece": Q, "fichier": "f1"}),
            StatusCode::NOT_FOUND,
            "brouillon_introuvable",
        ),
        (
            A,
            json!({"piece": "pas-un-uuid", "fichier": "f1"}),
            StatusCode::BAD_REQUEST,
            "piece_invalide",
        ),
        (
            A,
            json!({"piece": Q, "fichier": "f1", "autre": "x"}),
            StatusCode::BAD_REQUEST,
            "piece_invalide",
        ),
        (
            A,
            json!({"piece": Q, "fichier": "gros"}),
            StatusCode::PAYLOAD_TOO_LARGE,
            "piece_trop_grosse",
        ),
    ] {
        let refus = banc.copier(brouillon, corps).await;
        assert_eq!(
            (refus.status, refus.body["code"].as_str()),
            (statut, Some(code))
        );
    }
    assert_eq!(banc.pieces(A).await.as_array().map(Vec::len), Some(1));
    assert_eq!(banc.fichier("1", Q), None);
    // Une copie qui dépasserait le quota dit l’espace qu’il lui faut. L’original, sa copie
    // et le gros fichier comptent déjà.
    banc.ranger(
        "plein",
        "archive.zip",
        QUOTA - 5 - 5 - (LIMITE + 1) - 2,
        None,
    )?;
    let plein = banc.copier(A, json!({"piece": Q, "fichier": "f1"})).await;
    assert_eq!(plein.status, StatusCode::INSUFFICIENT_STORAGE);
    assert_eq!(
        (
            plein.body["necessaire"].as_u64(),
            plein.body["libre"].as_u64()
        ),
        (Some(5), Some(2))
    );
    assert_eq!(banc.fichier("1", Q), None);
    Ok(())
}
