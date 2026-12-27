-- Une fiche reste dans sa boîte. L'adresse du courrier d'origine reste une clé
-- de recherche même quand on choisit une autre adresse pour écrire.
CREATE TABLE person_cards (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    owner TEXT NOT NULL COLLATE NOCASE,
    version INTEGER NOT NULL DEFAULT 1,
    card TEXT NOT NULL CHECK(json_valid(card)),
    name TEXT AS (nullif(json_extract(card,'$.nom'),'')) STORED,
    label TEXT AS (nullif(json_extract(card,'$.etiquette'),'')) STORED,
    bundled INTEGER AS (json_extract(card,'$.grouper')) STORED,
    notify INTEGER AS (json_extract(card,'$.notifier')) STORED,
    hidden INTEGER AS (json_extract(card,'$.masquer')) STORED,
    PRIMARY KEY (account_id,owner)
) STRICT;

CREATE INDEX person_labels ON person_cards(account_id,label) WHERE label IS NOT NULL;

CREATE TABLE person_addresses (
    account_id INTEGER NOT NULL,
    address TEXT NOT NULL COLLATE NOCASE,
    owner TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (account_id,address),
    FOREIGN KEY (account_id,owner) REFERENCES person_cards ON DELETE CASCADE
) STRICT;
CREATE INDEX person_aliases ON person_addresses(account_id,owner);
CREATE VIEW person_settings AS
SELECT a.account_id,a.address,a.owner,c.name,c.label,c.bundled,c.notify,c.hidden
FROM person_addresses a JOIN person_cards c USING(account_id,owner);

-- L'index porte sur les adresses exactes, indépendamment de l'indexation des
-- corps. Il ne contient ni le texte du courrier ni les notes personnelles.
CREATE TABLE person_mail (
    account_id INTEGER NOT NULL,
    address TEXT NOT NULL COLLATE NOCASE,
    author INTEGER NOT NULL,
    folder_id INTEGER NOT NULL,
    uidvalidity INTEGER NOT NULL,
    uid INTEGER NOT NULL,
    PRIMARY KEY(account_id,address,author,folder_id,uidvalidity,uid),
    FOREIGN KEY(account_id,folder_id,uidvalidity,uid) REFERENCES messages
        ON UPDATE CASCADE ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX person_mail_by_message ON person_mail(account_id,folder_id,uidvalidity,uid);
CREATE VIEW person_participants AS
SELECT account_id,sender_address AS address,1 AS author,folder_id,uidvalidity,uid
FROM messages WHERE sender_address IS NOT NULL
UNION ALL
SELECT m.account_id,trim(json_extract(c.value,'$.address')),0,m.folder_id,m.uidvalidity,m.uid
FROM messages m, json_each(CASE WHEN json_valid(m.recipients) THEN m.recipients ELSE '{}' END) g,
     json_each(CASE WHEN g.type='array' THEN g.value ELSE '[]' END) c
WHERE g.key IN ('to','cc','bcc') AND c.type='object'
  AND json_type(c.value,'$.address')='text';

INSERT OR IGNORE INTO person_mail SELECT * FROM person_participants;
CREATE TRIGGER person_mail_add AFTER INSERT ON messages BEGIN
    INSERT OR IGNORE INTO person_mail SELECT * FROM person_participants
        WHERE (account_id,folder_id,uidvalidity,uid)=(NEW.account_id,NEW.folder_id,NEW.uidvalidity,NEW.uid);
END;
CREATE TRIGGER person_mail_change AFTER UPDATE OF sender_address,recipients ON messages
WHEN NEW.sender_address IS NOT OLD.sender_address OR NEW.recipients IS NOT OLD.recipients BEGIN
    DELETE FROM person_mail WHERE (account_id,folder_id,uidvalidity,uid)=(NEW.account_id,NEW.folder_id,NEW.uidvalidity,NEW.uid);
    INSERT OR IGNORE INTO person_mail SELECT * FROM person_participants
        WHERE (account_id,folder_id,uidvalidity,uid)=(NEW.account_id,NEW.folder_id,NEW.uidvalidity,NEW.uid);
END;
