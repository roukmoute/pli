//! Famille d’une pièce, pour filtrer la galerie par type : son type MIME, ou à défaut
//! l’extension de son nom quand le type est générique.

/// Familles de pièces, dans l’ordre où la galerie les propose.
pub(crate) const FAMILLES: [&str; 9] = [
    "image",
    "pdf",
    "document",
    "tableur",
    "presentation",
    "archive",
    "audio",
    "video",
    "autre",
];

fn par_type(mime: &str) -> Option<&'static str> {
    let (genre, sous_type) = mime.split_once('/')?;
    Some(match (genre, sous_type) {
        ("image", _) => "image",
        ("audio", _) => "audio",
        ("video", _) => "video",
        (_, "pdf") => "pdf",
        ("text", "csv") => "tableur",
        ("text", _) => "document",
        (_, s) if s.contains("spreadsheet") || s.contains("excel") => "tableur",
        (_, s) if s.contains("presentation") || s.contains("powerpoint") => "presentation",
        (_, s)
            if s.contains("wordprocessing")
                || s.contains("msword")
                || s.contains("opendocument.text")
                || s == "rtf" =>
        {
            "document"
        }
        (_, "zip" | "gzip" | "x-tar" | "x-7z-compressed" | "x-rar-compressed" | "vnd.rar")
        | (_, "x-bzip2" | "x-xz" | "x-zip-compressed") => "archive",
        _ => return None,
    })
}

fn par_extension(nom: &str) -> Option<&'static str> {
    let (_, extension) = nom.rsplit_once('.')?;
    Some(match extension.to_ascii_lowercase().as_str() {
        "pdf" => "pdf",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "svg" => "image",
        "doc" | "docx" | "odt" | "rtf" | "txt" | "md" => "document",
        "xls" | "xlsx" | "ods" | "csv" => "tableur",
        "ppt" | "pptx" | "odp" | "key" => "presentation",
        "zip" | "tar" | "gz" | "tgz" | "7z" | "rar" | "bz2" | "xz" => "archive",
        "mp3" | "m4a" | "ogg" | "wav" | "flac" => "audio",
        "mp4" | "mov" | "webm" | "mkv" | "avi" => "video",
        _ => return None,
    })
}

/// Famille de la pièce : son type, sauf s’il est générique, puis son extension.
pub(crate) fn famille(mime: &str, nom: Option<&str>) -> &'static str {
    par_type(mime)
        .or_else(|| nom.and_then(par_extension))
        .unwrap_or("autre")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_une_piece_par_son_type_puis_par_son_extension() {
        for (mime, nom, attendue) in [
            ("application/pdf", None, "pdf"),
            ("application/octet-stream", Some("Reçu.PDF"), "pdf"),
            ("image/png", Some("timbre.bin"), "image"),
            ("audio/mpeg", None, "audio"),
            ("video/mp4", None, "video"),
            ("text/csv", None, "tableur"),
            ("text/plain", None, "document"),
            ("application/vnd.ms-excel", None, "tableur"),
            (
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                None,
                "tableur",
            ),
            (
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                None,
                "presentation",
            ),
            ("application/vnd.ms-powerpoint", None, "presentation"),
            (
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                None,
                "document",
            ),
            ("application/msword", None, "document"),
            ("application/vnd.oasis.opendocument.text", None, "document"),
            ("application/rtf", None, "document"),
            ("application/zip", None, "archive"),
            ("application/x-7z-compressed", None, "archive"),
            ("application/vnd.rar", None, "archive"),
            ("application/x-bzip2", None, "archive"),
            ("application/octet-stream", Some("plan.ODS"), "tableur"),
            ("application/octet-stream", Some("notes.txt"), "document"),
            (
                "application/octet-stream",
                Some("diapos.key"),
                "presentation",
            ),
            (
                "application/octet-stream",
                Some("sauvegarde.tgz"),
                "archive",
            ),
            ("application/octet-stream", Some("photo.heic"), "image"),
            ("application/octet-stream", Some("voix.m4a"), "audio"),
            ("application/octet-stream", Some("film.mkv"), "video"),
            ("application/octet-stream", Some("mesures.bin"), "autre"),
            ("application/octet-stream", Some("sans-extension"), "autre"),
            ("application/octet-stream", None, "autre"),
            ("inconnu", None, "autre"),
        ] {
            assert_eq!(famille(mime, nom), attendue, "{mime} {nom:?}");
        }
        assert!(FAMILLES.contains(&famille("message/rfc822", None)));
    }
}
