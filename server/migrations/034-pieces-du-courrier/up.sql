-- Pièces de chaque lettre, lues dans sa structure MIME à l’import ou par le rattrapage :
-- la galerie « Pièces du courrier » les liste sans relire la messagerie. Une pièce suit sa
-- lettre quand elle change de dossier et disparaît avec elle. Sa famille sert au filtre par
-- type ; sa taille décodée est estimée depuis la taille transmise.
CREATE TABLE message_attachments (
    account_id INTEGER NOT NULL,
    folder_id INTEGER NOT NULL,
    uidvalidity INTEGER NOT NULL,
    uid INTEGER NOT NULL,
    part TEXT NOT NULL,
    name TEXT,
    mime TEXT NOT NULL,
    family TEXT NOT NULL CHECK (family IN
        ('image','pdf','document','tableur','presentation','archive','audio','video','autre')),
    size INTEGER NOT NULL CHECK (size >= 0),
    PRIMARY KEY (account_id, folder_id, uidvalidity, uid, part),
    FOREIGN KEY (account_id, folder_id, uidvalidity, uid)
        REFERENCES messages(account_id, folder_id, uidvalidity, uid)
        ON DELETE CASCADE ON UPDATE CASCADE
) STRICT;

CREATE INDEX message_attachments_family ON message_attachments(account_id, family);
