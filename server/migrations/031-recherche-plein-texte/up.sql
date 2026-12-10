-- Index plein texte des lettres. Chaque ligne porte le rowid de sa lettre. La colonne
-- `account` range la lettre dans le segment de son compte : une recherche ne lit que
-- celui-ci. Le texte du corps rejoint la ligne quand le rendu de la lettre arrive.
CREATE VIRTUAL TABLE message_search USING fts5(
    account, subject, sender, recipients, body,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
);

-- Champs indexés d’une lettre : nom et adresse de l’expéditeur, puis de chaque destinataire.
CREATE VIEW message_search_source AS
SELECT m.rowid AS rowid, m.account_id AS account, m.subject,
       trim(coalesce(m.sender_name,'') || ' ' || coalesce(m.sender_address,'')) AS sender,
       coalesce((SELECT group_concat(trim(coalesce(json_extract(c.value,'$.name'),'') || ' '
                                          || coalesce(json_extract(c.value,'$.address'),'')),' ')
                 FROM json_each(CASE WHEN json_valid(m.recipients) THEN m.recipients ELSE '[]' END) g,
                      json_each(CASE WHEN g.type='array' THEN g.value ELSE '[]' END) c
                 WHERE c.type='object'),'') AS recipients
FROM messages m;

-- Les lettres déjà connues entrent dans l’index sans texte : leur rendu le complétera.
INSERT INTO message_search(rowid,account,subject,sender,recipients,body)
SELECT rowid,account,subject,sender,recipients,'' FROM message_search_source;

CREATE TRIGGER search_message_added AFTER INSERT ON messages BEGIN
    INSERT INTO message_search(rowid,account,subject,sender,recipients,body)
    SELECT rowid,account,subject,sender,recipients,'' FROM message_search_source
    WHERE rowid=NEW.rowid;
END;

-- Une lettre retirée quitte l’index, y compris par la suppression de son dossier.
CREATE TRIGGER search_message_removed AFTER DELETE ON messages BEGIN
    DELETE FROM message_search WHERE rowid=OLD.rowid;
END;

CREATE TRIGGER search_message_changed
AFTER UPDATE OF account_id,subject,sender_name,sender_address,recipients ON messages BEGIN
    UPDATE message_search SET (account,subject,sender,recipients)=
        (SELECT account,subject,sender,recipients FROM message_search_source WHERE rowid=NEW.rowid)
    WHERE rowid=NEW.rowid;
END;

-- Un rendu retiré du cache emporte le texte indexé de sa lettre.
CREATE TRIGGER search_body_removed AFTER DELETE ON message_bodies BEGIN
    UPDATE message_search SET body='' WHERE rowid=(SELECT rowid FROM messages
        WHERE (account_id,folder_id,uidvalidity,uid)=(OLD.account_id,OLD.folder_id,OLD.uidvalidity,OLD.uid));
END;
