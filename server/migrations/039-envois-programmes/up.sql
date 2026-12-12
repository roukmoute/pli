-- Un envoi programmé attend son échéance, et un envoi annulé avant sa soumission ne part
-- jamais. Le nouvel état oblige à reconstruire la file, et avec elle ses demandes, qui la
-- désignent. Les copies gardent le rowid, qui ordonne la liste des envois.
CREATE TABLE outbox_039 (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    draft_id TEXT NOT NULL,
    draft_version INTEGER NOT NULL,
    message_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL DEFAULT 'en_attente'
        CHECK (state IN ('en_attente','tentative','accepte','classe','incertain','refuse','annule')),
    sender TEXT NOT NULL,
    recipients TEXT NOT NULL CHECK (json_valid(recipients)),
    -- La copie personnelle garde l’en-tête Cci séparé des octets soumis au relais.
    blind_header BLOB NOT NULL,
    mime BLOB,
    attachments TEXT NOT NULL CHECK (json_valid(attachments)),
    next_copy INTEGER NOT NULL DEFAULT 0,
    responses TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(responses)),
    failure TEXT
        CHECK (failure IN ('identification','destinataire','taille','temporaire','definitive')),
    attempts INTEGER NOT NULL DEFAULT 0,
    -- Heure Unix du prochain essai : l’échéance, la fin du délai d’annulation ou le report
    -- d’un refus temporaire. Zéro : dû tout de suite.
    next_attempt INTEGER NOT NULL DEFAULT 0,
    data_sent INTEGER NOT NULL DEFAULT 0 CHECK (data_sent IN (0,1)),
    subject TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL DEFAULT 0,
    release_thread TEXT,
    -- Échéance demandée, heure Unix en UTC. NULL pour un envoi immédiat.
    scheduled_at INTEGER,
    -- Fuseau IANA dans lequel l’échéance a été choisie, gardé pour l’afficher.
    time_zone TEXT CHECK ((time_zone IS NULL) = (scheduled_at IS NULL)),
    cancelled_at INTEGER CHECK ((cancelled_at IS NULL) = (state != 'annule')),
    PRIMARY KEY (account_id,id),
    UNIQUE (account_id,draft_id,draft_version,attachments)
) STRICT;
INSERT INTO outbox_039(rowid,account_id,id,draft_id,draft_version,message_id,state,sender,
        recipients,blind_header,mime,attachments,next_copy,responses,failure,attempts,
        next_attempt,data_sent,subject,created_at,release_thread)
    SELECT rowid,account_id,id,draft_id,draft_version,message_id,state,sender,recipients,
        blind_header,mime,attachments,next_copy,responses,failure,attempts,next_attempt,
        data_sent,subject,created_at,release_thread
    FROM outbox;

CREATE TABLE send_requests_039 (
    account_id INTEGER NOT NULL,
    operation TEXT NOT NULL,
    send_id TEXT NOT NULL,
    PRIMARY KEY (account_id,operation),
    FOREIGN KEY (account_id,send_id) REFERENCES outbox_039(account_id,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
INSERT INTO send_requests_039 SELECT account_id,operation,send_id FROM send_requests;

DROP TABLE send_requests;
DROP TABLE outbox;
ALTER TABLE outbox_039 RENAME TO outbox;
ALTER TABLE send_requests_039 RENAME TO send_requests;
CREATE UNIQUE INDEX outbox_active_draft ON outbox(account_id,draft_id)
    WHERE state IN ('en_attente','tentative','accepte','incertain');
CREATE INDEX outbox_work ON outbox(account_id,state,next_copy)
    WHERE state IN ('en_attente','accepte','tentative');
CREATE TRIGGER outbox_releases_thread AFTER UPDATE OF state ON outbox
WHEN NEW.state='accepte' AND OLD.state!='accepte' AND NEW.release_thread IS NOT NULL BEGIN
    DELETE FROM thread_marks
    WHERE (account_id,thread_id,mark)=(NEW.account_id,NEW.release_thread,'repondre_plus_tard');
END;

-- Secondes pendant lesquelles un envoi immédiat peut encore être annulé. Zéro : aucun délai.
ALTER TABLE compose_preferences ADD COLUMN undo_delay INTEGER NOT NULL DEFAULT 0
    CHECK (undo_delay IN (0,5,10,20,30));
