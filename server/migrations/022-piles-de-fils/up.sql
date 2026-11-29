-- Une marque par conversation et par compte. Les identifiants IMAP restent ceux
-- des messages qui composent le fil, y compris lorsqu’ils changent de dossier.
CREATE TABLE thread_marks (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    mark TEXT NOT NULL CHECK (mark IN ('repondre_plus_tard','de_cote')),
    PRIMARY KEY (account_id,thread_id)
) STRICT, WITHOUT ROWID;

INSERT INTO operation_kinds(kind,local) VALUES ('marquer_pile',1),('retirer_pile',1);
ALTER TABLE operations ADD COLUMN thread_mark TEXT
    CHECK (thread_mark IN ('repondre_plus_tard','de_cote'));

-- Les listes et leurs compteurs utilisent la même projection que le reste de la boîte.
DROP VIEW list_members;
CREATE VIEW list_members AS
SELECT r.account_id, r.thread_id AS item, 'dossier/' || r.folder_id AS scope,
       r.folder_id, r.uidvalidity, r.uid, r.received_at, r.flags, r.has_attachments
FROM routed_messages r JOIN folders f ON f.id=r.folder_id
WHERE f.role IS NOT 'inbox' OR r.destination IS NOT NULL
UNION ALL
SELECT account_id, thread_id, destination, folder_id, uidvalidity, uid, received_at, flags, has_attachments
FROM routed_messages WHERE destination IS NOT NULL
UNION ALL
SELECT account_id, sender_address, 'tri', folder_id, uidvalidity, uid, received_at, flags, has_attachments
FROM routed_messages WHERE screening_state='en_attente'
UNION ALL
SELECT r.account_id, r.thread_id, 'favoris', r.folder_id, r.uidvalidity, r.uid, r.received_at,
       r.flags, r.has_attachments
FROM routed_messages r JOIN folders f ON f.id=r.folder_id
WHERE (f.role IS NOT 'inbox' OR r.destination IS NOT NULL)
  AND f.role IS NOT 'trash' AND f.role IS NOT 'junk'
  AND EXISTS(SELECT 1 FROM json_each(r.flags) WHERE lower(value)='\flagged')
UNION ALL
SELECT r.account_id,r.thread_id,t.mark,r.folder_id,r.uidvalidity,r.uid,r.received_at,
       r.flags,r.has_attachments
FROM readable_messages r
JOIN thread_marks t ON (t.account_id,t.thread_id)=(r.account_id,r.thread_id);

CREATE TRIGGER thread_mark_added AFTER INSERT ON thread_marks BEGIN
    INSERT INTO list_refresh VALUES(NEW.account_id,NEW.thread_id);
END;
CREATE TRIGGER thread_mark_removed AFTER DELETE ON thread_marks BEGIN
    INSERT INTO list_refresh VALUES(OLD.account_id,OLD.thread_id);
END;
CREATE TRIGGER thread_mark_changed AFTER UPDATE OF mark ON thread_marks
WHEN NEW.mark != OLD.mark BEGIN
    INSERT INTO list_refresh VALUES(NEW.account_id,NEW.thread_id);
END;

-- Un nouvel en-tête References peut réunir deux fils jusque-là distincts.
-- Une marque déjà choisie pour le fil d’arrivée garde la priorité.
CREATE TRIGGER thread_mark_merged AFTER UPDATE OF thread_id ON messages
WHEN NEW.thread_id != OLD.thread_id BEGIN
    INSERT INTO thread_marks(account_id,thread_id,mark)
        SELECT NEW.account_id,NEW.thread_id,mark FROM thread_marks
        WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id)
        ON CONFLICT DO NOTHING;
    DELETE FROM thread_marks WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id)
        AND NOT EXISTS (SELECT 1 FROM messages
                        WHERE (account_id,thread_id)=(OLD.account_id,OLD.thread_id));
END;
