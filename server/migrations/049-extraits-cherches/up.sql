-- Tant que le texte d’une lettre manque à l’index, son extrait y tient sa place : une lettre
-- jamais ouverte se trouve déjà par ses premières lignes. Le rendu de la lettre remplace
-- l’extrait par tout son texte, et un rendu retiré du cache le rend à l’extrait.
DROP TRIGGER search_message_added;
CREATE TRIGGER search_message_added AFTER INSERT ON messages BEGIN
    INSERT INTO message_search(rowid,account,subject,sender,recipients,body,attachments)
    SELECT rowid,account,subject,sender,recipients,coalesce(NEW.snippet,''),attachments
    FROM message_search_source WHERE rowid=NEW.rowid;
END;

DROP TRIGGER search_body_removed;
CREATE TRIGGER search_body_removed AFTER DELETE ON message_bodies BEGIN
    UPDATE message_search SET body=coalesce((SELECT snippet FROM messages
        WHERE rowid=message_search.rowid),'')
    WHERE rowid=(SELECT rowid FROM messages
        WHERE (account_id,folder_id,uidvalidity,uid)=(OLD.account_id,OLD.folder_id,OLD.uidvalidity,OLD.uid));
END;

-- Les lettres déjà connues sans texte reçoivent leur extrait.
UPDATE message_search SET body=coalesce((SELECT snippet FROM messages
    WHERE rowid=message_search.rowid),'')
WHERE body='';
