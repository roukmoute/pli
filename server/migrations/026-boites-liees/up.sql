DROP INDEX accounts_one_per_user;
CREATE INDEX accounts_by_user ON accounts(user_id, id);

-- La boîte de connexion principale peut gérer les rattachements.
CREATE TABLE mailbox_owners (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    primary_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE
) STRICT;
INSERT INTO mailbox_owners SELECT user_id,id FROM accounts;
CREATE TABLE mailbox_sequence (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL
) STRICT;
INSERT INTO mailbox_sequence SELECT 1,coalesce(max(id),0) FROM accounts;
CREATE TRIGGER mailbox_added AFTER INSERT ON accounts BEGIN
    INSERT OR IGNORE INTO mailbox_owners VALUES(NEW.user_id,NEW.id);
    UPDATE mailbox_sequence SET last_id=max(last_id,NEW.id);
END;

-- account_id dans sessions reste la boîte par laquelle le secret a été prouvé.
CREATE TABLE session_selection (
    token_hash BLOB PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
    active_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    manage INTEGER NOT NULL CHECK(manage IN (0,1))
) STRICT;
INSERT INTO session_selection SELECT token_hash,account_id,1 FROM sessions;
CREATE TRIGGER mailbox_session AFTER INSERT ON sessions BEGIN
    INSERT INTO session_selection VALUES(NEW.token_hash,NEW.account_id,
        EXISTS(SELECT 1 FROM mailbox_owners WHERE primary_id=NEW.account_id));
END;
CREATE VIEW session_mailboxes AS
SELECT s.token_hash,s.expires_at,a.id,a.address,a.user_id,r.screening_revision,
       a.id=coalesce(p.active_id,s.account_id) AS active,
       p.manage AND o.primary_id=s.account_id AS manage, o.primary_id
FROM sessions s JOIN session_selection p USING(token_hash)
JOIN accounts login ON login.id=s.account_id
JOIN mailbox_owners o ON o.user_id=login.user_id
JOIN accounts a ON a.user_id=login.user_id
   AND (a.id=s.account_id OR (p.manage AND o.primary_id=s.account_id))
JOIN account_revisions r ON r.account_id=a.id
WHERE s.expires_at>unixepoch();

-- Le processus peut s’arrêter entre la transaction SQLite et la purge des octets.
CREATE TABLE removed_mailbox_files (account_id INTEGER PRIMARY KEY) STRICT;
