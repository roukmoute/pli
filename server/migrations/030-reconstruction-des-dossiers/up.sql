-- Une nouvelle génération IMAP se reconstruit à côté de l’ancienne. Les vues gardent
-- l’ancienne jusqu’à la bascule, qui publie la reconstruction en une seule écriture.
ALTER TABLE folders ADD COLUMN rebuild_uidvalidity INTEGER;
ALTER TABLE folders ADD COLUMN rebuild_uidnext INTEGER;
-- Opération sur d’anciens identifiants que le rapprochement n’a pas su rattacher :
-- elle n’est jamais appliquée et attend la vérification de l’utilisateur.
ALTER TABLE operations ADD COLUMN a_verifier INTEGER NOT NULL DEFAULT 0
    CHECK (a_verifier IN (0,1));
-- Rapprochement d’une lettre entre deux générations d’un même dossier.
CREATE INDEX messages_identity ON messages(folder_id, uidvalidity, message_id);

-- Une lettre d’une autre génération que celle du dossier n’apparaît dans aucune vue :
-- l’écrire ne rafraîchit aucune liste. Un dossier disparu rafraîchit toujours.
DROP TRIGGER list_message_insert;
CREATE TRIGGER list_message_insert AFTER INSERT ON messages
WHEN NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND uidvalidity IS NOT NEW.uidvalidity)
BEGIN
    INSERT INTO list_refresh VALUES (NEW.account_id, NEW.thread_id);
    INSERT INTO list_refresh SELECT NEW.account_id, NEW.sender_address
        WHERE EXISTS (SELECT 1 FROM sender_decisions WHERE account_id=NEW.account_id
                      AND address=NEW.sender_address AND state='en_attente');
END;
-- L’avancement de l’import compte aussi les lettres d’une reconstruction.
CREATE TRIGGER import_message_counted AFTER INSERT ON messages BEGIN
    UPDATE folder_imports SET indexed=min(expected,indexed+1)
        WHERE folder_id=NEW.folder_id AND uidvalidity=NEW.uidvalidity AND NEW.uid<until_uid;
END;
DROP TRIGGER list_message_delete;
CREATE TRIGGER list_message_delete AFTER DELETE ON messages
WHEN NOT EXISTS (SELECT 1 FROM folders WHERE id=OLD.folder_id AND uidvalidity IS NOT OLD.uidvalidity)
BEGIN
    INSERT INTO list_refresh VALUES (OLD.account_id, OLD.thread_id);
    INSERT INTO list_refresh SELECT OLD.account_id, OLD.sender_address
        WHERE EXISTS (SELECT 1 FROM list_threads WHERE account_id=OLD.account_id
                      AND item=OLD.sender_address AND scope='tri');
END;
DROP TRIGGER list_message_update;
CREATE TRIGGER list_message_update AFTER UPDATE ON messages
WHEN NOT EXISTS (SELECT 1 FROM folders WHERE id=OLD.folder_id AND uidvalidity IS NOT OLD.uidvalidity)
  OR NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND uidvalidity IS NOT NEW.uidvalidity)
BEGIN
    INSERT INTO list_refresh SELECT OLD.account_id, OLD.thread_id UNION SELECT NEW.account_id, NEW.thread_id;
    INSERT INTO list_refresh SELECT account_id,address FROM sender_decisions
        WHERE state='en_attente' AND (account_id,address) IN
              ((OLD.account_id,OLD.sender_address),(NEW.account_id,NEW.sender_address));
END;

-- Les lettres laissées par une ancienne génération n’étaient plus visibles nulle part.
DELETE FROM messages WHERE uidvalidity IS NOT
    (SELECT f.uidvalidity FROM folders f WHERE f.id=messages.folder_id);
