-- Le propriétaire est une personne, indépendamment de la boîte affichée.
-- Une suppression ne doit jamais transférer ses droits au prochain inscrit.
CREATE TABLE installation (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    invitations_only INTEGER NOT NULL CHECK(invitations_only IN (0,1))
) STRICT;
INSERT INTO installation SELECT 1,user_id,1 FROM mailbox_owners ORDER BY primary_id LIMIT 1;

-- Les installations pilotées par /admin gardent la politique de leurs profils.
CREATE TRIGGER first_mailbox_owner AFTER INSERT ON mailbox_owners
WHEN NOT EXISTS (SELECT 1 FROM installation) BEGIN
    INSERT INTO installation VALUES(1,NEW.user_id,0);
END;

CREATE TABLE invitations (
    address TEXT PRIMARY KEY COLLATE NOCASE,
    token_hash BLOB UNIQUE NOT NULL,
    expires_at INTEGER NOT NULL,
    issuer INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
) STRICT;

-- Une configuration privée ne peut jamais définir les serveurs d’un domaine.
CREATE TABLE personal_mailboxes (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    address TEXT UNIQUE COLLATE NOCASE NOT NULL,
    smtp_login TEXT,
    smtp_secret BLOB,
    CHECK ((smtp_login IS NULL) = (smtp_secret IS NULL))
) STRICT;
