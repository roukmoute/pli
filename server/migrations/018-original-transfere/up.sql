-- Copie immuable de la lettre jointe, même après son déplacement dans la messagerie.
CREATE TABLE draft_originals (
    account_id INTEGER NOT NULL,
    draft_id TEXT NOT NULL,
    source BLOB NOT NULL,
    PRIMARY KEY (account_id, draft_id),
    FOREIGN KEY (account_id, draft_id) REFERENCES drafts(account_id, id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
