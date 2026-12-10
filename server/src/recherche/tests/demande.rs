use super::*;
use crate::recherche::{Filtres, expression};

/// Compte d’une saisie sans mot cherchable : il ne change rien à son refus.
const COMPTE: i64 = 4;

#[test]
fn chaque_mot_trouve_les_mots_qu_il_commence_dans_le_segment_du_compte() {
    let champs = |compte: i64, termes: &str| {
        format!(
            "account:\"{compte}\" AND {{subject sender recipients body attachments}}:({termes})"
        )
    };
    assert_eq!(
        expression(7, " facture  ab ", &Filtres::default()).as_deref(),
        Some(champs(7, "\"facture\"* \"ab\"*").as_str())
    );
    // Une dernière partie d’un seul caractère se cherche entière.
    for (saisie, termes) in [
        ("a", "\"a\""),
        ("l'a", "\"l'a\""),
        ("a.bc", "\"a.bc\"*"),
        ("facture,", "\"facture,\"*"),
        ("\"devis\"", "\"\"\"devis\"\"\"*"),
        ("!! x", "\"x\""),
    ] {
        assert_eq!(
            expression(1, saisie, &Filtres::default()).as_deref(),
            Some(champs(1, termes).as_str()),
            "{saisie}"
        );
    }
    for saisie in ["", "   ", "!! ?", "- \""] {
        assert_eq!(
            expression(COMPTE, saisie, &Filtres::default()),
            None,
            "{saisie:?}"
        );
    }
}

#[tokio::test]
async fn refuse_une_recherche_invalide() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre(&db, 1, 1, "fil-a", "noa@recette.test", "Facture")?;
    }
    let longue = "f".repeat(256);
    for (chemin, attendu) in [
        (
            url("facture", "taille=1&perimetre=reception"),
            StatusCode::OK,
        ),
        (
            url("facture", "taille=100&perimetre=reception"),
            StatusCode::OK,
        ),
        (
            url(&format!(" {longue} "), "perimetre=reception"),
            StatusCode::OK,
        ),
        (
            url(&format!("{longue}e"), "perimetre=reception"),
            StatusCode::BAD_REQUEST,
        ),
        (
            url("facture", "taille=0&perimetre=reception"),
            StatusCode::BAD_REQUEST,
        ),
        (
            url("facture", "taille=101&perimetre=reception"),
            StatusCode::BAD_REQUEST,
        ),
        (
            url("facture", "taille=x&perimetre=reception"),
            StatusCode::BAD_REQUEST,
        ),
        (url("   ", "perimetre=reception"), StatusCode::BAD_REQUEST),
        (url("!!", "perimetre=reception"), StatusCode::BAD_REQUEST),
        (url("facture", "perimetre=inconnu"), StatusCode::BAD_REQUEST),
        (
            url("facture", "perimetre=dossier/x"),
            StatusCode::BAD_REQUEST,
        ),
        (
            url("facture", "perimetre=dossier/99"),
            StatusCode::NOT_FOUND,
        ),
        (url("facture", ""), StatusCode::BAD_REQUEST),
        (
            "/api/v1/search?perimetre=reception".into(),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let (statut, corps) = appeler(&router, &chemin, Some(1)).await?;
        assert_eq!(statut, attendu, "{chemin} {corps}");
        if attendu == StatusCode::BAD_REQUEST {
            assert_eq!(corps["code"], "recherche_invalide", "{chemin}");
        }
    }
    // Un dossier écrit autrement se range sous sa clé de liste.
    let dossier = chercher(&router, "facture", "perimetre=dossier/%2B1").await?;
    assert_eq!(dossier["perimetre"], "dossier/1");
    assert_eq!(fils(&dossier), ["fil-a"]);
    Ok(())
}
