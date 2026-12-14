use super::*;

fn fils(page: &Value) -> usize {
    page["nouveaux"].as_array().unwrap().len()
}

#[tokio::test]
async fn la_taille_de_page_reglee_sert_les_requetes_sans_taille() -> Result<(), Error> {
    let app = boite()?;
    {
        let db = app.db.writer()?;
        for uid in 1..=7 {
            lettre(
                &db,
                1,
                uid,
                &format!("fil-{uid}"),
                "noa@recette.test",
                json!([]),
            )?;
        }
    }
    let reglee = router(PageConfig::parse(Some("3"))?).with_state(app.db.clone());
    let chemin = "/v1/views/reception";
    let premiere = lire(&reglee, chemin).await?;
    assert_eq!(fils(&premiere), 3);
    let suite = premiere["curseur_suivant"].as_str().unwrap();
    let deuxieme = lire(&reglee, &format!("{chemin}?curseur={suite}")).await?;
    assert_eq!(fils(&deuxieme), 3);
    assert_eq!(deuxieme["nouveaux"][0]["id"], "fil-4");
    let dossier = lire(&reglee, "/v1/folders/1/messages").await?;
    assert_eq!(fils(&dossier), 3);
    // Une taille demandée l’emporte sur le réglage, qui laisse l’import intact.
    assert_eq!(
        fils(&lire(&reglee, &format!("{chemin}?taille=5")).await?),
        5
    );
    assert_eq!(fils(&lire(&app.router(), RECEPTION).await?), 7);
    Ok(())
}

#[test]
fn le_reglage_accepte_de_1_a_100_fils_et_vaut_30_par_defaut() {
    for (texte, taille) in [
        (None, 30),
        (Some(""), 30),
        (Some("1"), 1),
        (Some("100"), 100),
    ] {
        assert_eq!(PageConfig::parse(texte).unwrap().size, taille, "{texte:?}");
    }
    for texte in ["0", "101", "-3", "vingt", " 20"] {
        let erreur = PageConfig::parse(Some(texte)).err().unwrap().to_string();
        assert_eq!(erreur, "WEBMAIL_PAGE_SIZE doit être un entier de 1 à 100.");
    }
}

#[tokio::test]
async fn la_premiere_page_prend_la_taille_choisie_par_le_compte_ou_imposee_par_l_instance()
-> Result<(), Error> {
    let app = boite()?;
    {
        let db = app.db.writer()?;
        for uid in 1..=7 {
            lettre(
                &db,
                1,
                uid,
                &format!("fil-{uid}"),
                "noa@recette.test",
                json!([]),
            )?;
        }
    }
    let routeur = router(PageConfig::parse(Some("3"))?).with_state(app.db.clone());
    let chemin = "/v1/views/reception";
    let choix = crate::preferences::DuCompte {
        lignes_par_page: Some(5),
        ..Default::default()
    };
    crate::preferences::stockage::regler_compte(&app.db, 1, &choix)?;
    assert_eq!(fils(&lire(&routeur, chemin).await?), 5);
    assert_eq!(fils(&lire(&routeur, "/v1/folders/1/messages").await?), 5);
    // Une taille demandée l’emporte encore, comme pour la suite d’une liste.
    assert_eq!(
        fils(&lire(&routeur, &format!("{chemin}?taille=2")).await?),
        2
    );
    // Verrouillée par l’instance, sa taille s’impose au compte.
    let mut instance = crate::preferences::stockage::globaux(&*app.db.reader()?)?;
    instance.lignes_par_page = crate::preferences::Reglage {
        valeur: Some(4),
        modifiable: false,
    };
    crate::preferences::stockage::regler_globaux(&app.db, &instance)?;
    assert_eq!(fils(&lire(&routeur, chemin).await?), 4);
    Ok(())
}
