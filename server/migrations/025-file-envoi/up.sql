-- Le reçu survit au brouillon et au corps MIME, qui est libéré après le classement.
CREATE TABLE outbox (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    draft_id TEXT NOT NULL,
    draft_version INTEGER NOT NULL,
    message_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL DEFAULT 'en_attente'
        CHECK (state IN ('en_attente','tentative','accepte','classe','incertain','refuse')),
    sender TEXT NOT NULL,
    recipients TEXT NOT NULL CHECK (json_valid(recipients)),
    -- La copie personnelle garde l’en-tête Cci séparé des octets soumis au relais.
    blind_header BLOB NOT NULL,
    mime BLOB,
    attachments TEXT NOT NULL CHECK (json_valid(attachments)),
    next_copy INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id,id),
    UNIQUE (account_id,draft_id,draft_version,attachments)
) STRICT;
CREATE UNIQUE INDEX outbox_active_draft ON outbox(account_id,draft_id)
    WHERE state IN ('en_attente','tentative','accepte','incertain');
CREATE INDEX outbox_work ON outbox(account_id,state,next_copy)
    WHERE state IN ('en_attente','accepte','tentative');

-- Une répétition HTTP garde son reçu, même si deux onglets ont choisi des clés différentes.
CREATE TABLE send_requests (
    account_id INTEGER NOT NULL,
    operation TEXT NOT NULL,
    send_id TEXT NOT NULL,
    PRIMARY KEY (account_id,operation),
    FOREIGN KEY (account_id,send_id) REFERENCES outbox(account_id,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

-- Les transferts ordinaires gardent aussi la source de leurs pièces pour un envoi ultérieur.
CREATE TABLE draft_forward_sources (
    account_id INTEGER NOT NULL,
    draft_id TEXT NOT NULL,
    source BLOB NOT NULL,
    PRIMARY KEY (account_id,draft_id),
    FOREIGN KEY (account_id,draft_id) REFERENCES drafts(account_id,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
