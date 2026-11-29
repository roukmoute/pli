-- Lien d’un brouillon avec la lettre à laquelle il répond ou qu’il transfère.
-- Les identifiants de la conversation, sans chevrons, dans l’ordre de l’en-tête References.
ALTER TABLE drafts ADD COLUMN reference_ids TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(reference_ids));
-- Lettre d’origine, « dossier-génération-UID », et son fil au moment de la réponse.
ALTER TABLE drafts ADD COLUMN origin TEXT;
ALTER TABLE drafts ADD COLUMN origin_thread TEXT;
-- Geste qui a créé le brouillon : la fin de sa route.
ALTER TABLE drafts ADD COLUMN kind TEXT
    CHECK (kind IN ('reply','reply-all','forward'));
-- Pièces de la lettre transférée, reprises par référence.
ALTER TABLE drafts ADD COLUMN forwarded TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(forwarded));
