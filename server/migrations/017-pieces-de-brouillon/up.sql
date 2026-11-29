-- Fichier joint à un brouillon. Ses octets arrivent par morceaux dans le dossier des
-- fichiers du compte : `location` y désigne le fichier, `received` ce qui en est écrit.
CREATE TABLE draft_attachments (
    account_id INTEGER NOT NULL,
    draft_id TEXT NOT NULL,
    -- Identifiant choisi par le navigateur.
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    received INTEGER NOT NULL DEFAULT 0 CHECK (received BETWEEN 0 AND size),
    state TEXT NOT NULL GENERATED ALWAYS AS
        (CASE WHEN received=size THEN 'complete' ELSE 'en_cours' END) VIRTUAL,
    location TEXT NOT NULL,
    PRIMARY KEY (account_id, id),
    FOREIGN KEY (account_id, draft_id) REFERENCES drafts(account_id, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX draft_attachments_by_draft ON draft_attachments(account_id, draft_id);
