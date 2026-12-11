-- Destinataires que le relais SMTP a acceptés pour un envoi du compte : les seules
-- suggestions de la rédaction. L’adresse se range en minuscules ; le nom est le dernier
-- connu, le compte et la date servent à classer.
CREATE TABLE sent_recipients (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    name TEXT,
    last_sent INTEGER NOT NULL,
    sent_count INTEGER NOT NULL CHECK (sent_count > 0),
    PRIMARY KEY (account_id, address)
) STRICT;

-- Recherche par début de mot, sans casse ni accents, dans le nom et l’adresse.
CREATE VIRTUAL TABLE sent_recipient_search USING fts5(
    account, name, address,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '1 2 3'
);

CREATE TRIGGER sent_recipient_added AFTER INSERT ON sent_recipients BEGIN
    INSERT INTO sent_recipient_search(rowid,account,name,address)
    VALUES (NEW.rowid,NEW.account_id,coalesce(NEW.name,''),NEW.address);
END;

CREATE TRIGGER sent_recipient_renamed AFTER UPDATE OF name ON sent_recipients BEGIN
    UPDATE sent_recipient_search SET name=coalesce(NEW.name,'') WHERE rowid=NEW.rowid;
END;

-- Une boîte retirée emporte ses destinataires, et eux leur ligne de recherche.
CREATE TRIGGER sent_recipient_removed AFTER DELETE ON sent_recipients BEGIN
    DELETE FROM sent_recipient_search WHERE rowid=OLD.rowid;
END;

-- Les envois déjà acceptés par le relais apportent leurs destinataires acceptés, avec le
-- dernier nom non vide que leur donnait un brouillon envoyé encore conservé.
WITH acceptes AS (
    SELECT o.account_id, lower(json_extract(r.value,'$.adresse')) AS address, o.created_at,
           o.draft_id
    FROM outbox o, json_each(CASE WHEN json_valid(o.responses) THEN o.responses ELSE '[]' END) r
    WHERE o.state IN ('accepte','classe') AND json_extract(r.value,'$.code')/100=2
), noms AS (
    SELECT a.account_id, a.address, a.created_at,
           nullif(trim(json_extract(c.value,'$.name')),'') AS name
    FROM acceptes a JOIN drafts d ON (d.account_id,d.id)=(a.account_id,a.draft_id),
         json_each(d.recipients) g,
         json_each(CASE WHEN g.type='array' THEN g.value ELSE '[]' END) c
    WHERE c.type='object' AND lower(json_extract(c.value,'$.address'))=a.address
)
INSERT INTO sent_recipients(account_id,address,name,last_sent,sent_count)
SELECT a.account_id, a.address,
       (SELECT n.name FROM noms n
        WHERE (n.account_id,n.address)=(a.account_id,a.address) AND n.name IS NOT NULL
        ORDER BY n.created_at DESC LIMIT 1),
       max(a.created_at), count(*)
FROM acceptes a
GROUP BY a.account_id, a.address;
