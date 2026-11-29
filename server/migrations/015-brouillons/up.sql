-- Un brouillon naît dans le navigateur, qui choisit son identifiant. Chaque
-- enregistrement accepté augmente sa version, puis attend son dépôt dans le
-- dossier Brouillons de la messagerie.
CREATE TABLE drafts (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    -- Adresse d’envoi choisie parmi celles du compte.
    identity TEXT NOT NULL,
    recipients TEXT NOT NULL CHECK (json_valid(recipients)),
    subject TEXT NOT NULL,
    body_text TEXT NOT NULL,
    -- Toujours assaini avant d’être écrit.
    body_html TEXT NOT NULL,
    -- Message-ID de la lettre à laquelle ce brouillon répond.
    in_reply_to TEXT,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    deposit TEXT NOT NULL DEFAULT 'en_attente'
        CHECK (deposit IN ('en_attente','depose','refuse','sans_dossier')),
    -- Un brouillon abandonné reste le temps de retirer sa copie de la messagerie.
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1)),
    PRIMARY KEY (account_id, id)
) STRICT, WITHOUT ROWID;
CREATE INDEX drafts_pending ON drafts(account_id) WHERE deposit='en_attente';
