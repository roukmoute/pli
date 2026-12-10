-- Noms des pièces d’une lettre, lus dans sa structure MIME et séparés par un saut de ligne.
-- NULL : pas encore lus, pour une lettre importée avant cette version.
ALTER TABLE messages ADD COLUMN attachment_names TEXT;

-- Les listes ne montrent pas les noms des pièces : les apprendre ne recalcule aucun fil et
-- ne change pas la révision du compte. Le déclencheur nomme donc toutes les autres colonnes.
DROP TRIGGER list_message_update;
CREATE TRIGGER list_message_update
AFTER UPDATE OF account_id,folder_id,uidvalidity,uid,message_id,sender_address,sender_name,
    recipients,subject,sent_at,received_at,flags,size,has_attachments,snippet,thread_id,moving,
    origin_folder,placed,own_destination ON messages
WHEN NOT EXISTS (SELECT 1 FROM folders WHERE id=OLD.folder_id AND uidvalidity IS NOT OLD.uidvalidity)
  OR NOT EXISTS (SELECT 1 FROM folders WHERE id=NEW.folder_id AND uidvalidity IS NOT NEW.uidvalidity)
BEGIN
    INSERT INTO list_refresh SELECT OLD.account_id, OLD.thread_id UNION SELECT NEW.account_id, NEW.thread_id;
    INSERT INTO list_refresh SELECT account_id,address FROM sender_decisions
        WHERE state='en_attente' AND (account_id,address) IN
              ((OLD.account_id,OLD.sender_address),(NEW.account_id,NEW.sender_address));
END;

-- L’index gagne la colonne des noms de pièces. FTS5 n’ajoute pas de colonne : la table est
-- recréée, et le texte déjà indexé des lettres lues passe dans la nouvelle.
DROP TRIGGER search_message_added;
DROP TRIGGER search_message_removed;
DROP TRIGGER search_message_changed;
DROP TRIGGER search_body_removed;
DROP VIEW message_search_source;

CREATE TABLE search_text_copy (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT;
INSERT INTO search_text_copy SELECT rowid, body FROM message_search WHERE body<>'';
DROP TABLE message_search;

CREATE VIRTUAL TABLE message_search USING fts5(
    account, subject, sender, recipients, body, attachments,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
);

-- Champs indexés d’une lettre : nom et adresse de l’expéditeur, puis de chaque destinataire,
-- et noms de ses pièces.
CREATE VIEW message_search_source AS
SELECT m.rowid AS rowid, m.account_id AS account, m.subject,
       trim(coalesce(m.sender_name,'') || ' ' || coalesce(m.sender_address,'')) AS sender,
       coalesce((SELECT group_concat(trim(coalesce(json_extract(c.value,'$.name'),'') || ' '
                                          || coalesce(json_extract(c.value,'$.address'),'')),' ')
                 FROM json_each(CASE WHEN json_valid(m.recipients) THEN m.recipients ELSE '[]' END) g,
                      json_each(CASE WHEN g.type='array' THEN g.value ELSE '[]' END) c
                 WHERE c.type='object'),'') AS recipients,
       coalesce(m.attachment_names,'') AS attachments
FROM messages m;

INSERT INTO message_search(rowid,account,subject,sender,recipients,body,attachments)
SELECT s.rowid,s.account,s.subject,s.sender,s.recipients,coalesce(c.body,''),s.attachments
FROM message_search_source s LEFT JOIN search_text_copy c ON c.id=s.rowid;
DROP TABLE search_text_copy;

CREATE TRIGGER search_message_added AFTER INSERT ON messages BEGIN
    INSERT INTO message_search(rowid,account,subject,sender,recipients,body,attachments)
    SELECT rowid,account,subject,sender,recipients,'',attachments FROM message_search_source
    WHERE rowid=NEW.rowid;
END;

-- Une lettre retirée quitte l’index, y compris par la suppression de son dossier.
CREATE TRIGGER search_message_removed AFTER DELETE ON messages BEGIN
    DELETE FROM message_search WHERE rowid=OLD.rowid;
END;

CREATE TRIGGER search_message_changed
AFTER UPDATE OF account_id,subject,sender_name,sender_address,recipients,attachment_names
ON messages BEGIN
    UPDATE message_search SET (account,subject,sender,recipients,attachments)=
        (SELECT account,subject,sender,recipients,attachments FROM message_search_source
         WHERE rowid=NEW.rowid)
    WHERE rowid=NEW.rowid;
END;

-- Un rendu retiré du cache emporte le texte indexé de sa lettre.
CREATE TRIGGER search_body_removed AFTER DELETE ON message_bodies BEGIN
    UPDATE message_search SET body='' WHERE rowid=(SELECT rowid FROM messages
        WHERE (account_id,folder_id,uidvalidity,uid)=(OLD.account_id,OLD.folder_id,OLD.uidvalidity,OLD.uid));
END;
