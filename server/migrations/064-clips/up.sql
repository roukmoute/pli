-- La clé de la lettre suit les déplacements IMAP dont Pli reçoit le nouvel UID.
-- Un clip n'est jamais réattribué après suppression, même depuis un autre onglet.
CREATE TABLE clips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    folder_id INTEGER NOT NULL,
    uidvalidity INTEGER NOT NULL,
    uid INTEGER NOT NULL,
    excerpt TEXT NOT NULL,
    FOREIGN KEY (account_id,folder_id,uidvalidity,uid) REFERENCES messages
        ON UPDATE CASCADE ON DELETE CASCADE
) STRICT;
CREATE INDEX clips_by_account ON clips(account_id,id DESC);
CREATE INDEX clips_by_message ON clips(account_id,folder_id,uidvalidity,uid);
