use super::*;
use mail_parser::MessageParser;

fn eligible(de: &str, autres: &str) -> bool {
    let source = format!("Return-Path: <{de}>\r\n{autres}\r\n\r\n");
    let message = MessageParser::new()
        .parse_headers(source.as_bytes())
        .unwrap();
    personnel(message.headers(), de)
}

#[test]
fn retour_unique_et_humain() {
    let de = "alice@recette.test";
    assert!(eligible(
        de,
        "Auto-Submitted: no\r\nPrecedence: normal\r\nX-Spam-Status: No, score=-2\r\nReply-To: autre@recette.test"
    ));
    for champ in [
        "Auto-Submitted: auto-replied",
        "Auto-Submitted: auto-generated",
        "Precedence: list",
        "List-Id: test",
        "List-Unsubscribe: <mailto:liste@recette.test>",
        "X-Auto-Response-Suppress: All",
        "Return-Path: <alice@recette.test>",
        "Content-Type: multipart/report; report-type=delivery-status",
        "X-Spam-Flag: YES",
        "X-Spam: yes",
        "X-Spam-Status: Yes, score=7",
        "Feedback-ID: liste",
    ] {
        assert!(!eligible(de, champ), "{champ}");
    }
    for robot in [
        "no-reply",
        "Do_not_reply",
        "postmaster",
        "MAILER-DAEMON",
        "newsLetter",
        "notifications",
        "bounce+123",
    ] {
        assert!(!eligible(&format!("{robot}@recette.test"), ""), "{robot}");
    }
    assert!(!eligible("invalide", ""));
    for retour in [
        "From: Alice",
        "Return-Path: <>",
        "Return-Path: <autre@recette.test>",
    ] {
        let brut = format!("{retour}\r\n\r\n");
        let m = MessageParser::new().parse_headers(brut.as_bytes()).unwrap();
        assert!(!personnel(m.headers(), de));
    }
}

#[test]
fn ecarte_les_recus_et_notifications() {
    assert!(!transactionnel("On déjeune demain ?"));
    for titre in [
        "[SPAM] colis",
        "Votre facture du mois",
        "Confirmation d’achat",
        "ORDER CONFIRMATION",
        "Notification automatique",
        "Delivery Status Notification",
    ] {
        assert!(transactionnel(titre), "{titre}");
    }
}
