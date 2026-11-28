-- Déplacer vers les Indésirables, ou en sortir : deux déplacements comme les autres.
INSERT INTO operation_kinds(kind) VALUES ('vers_indesirables'),('sortir_des_indesirables');

-- Favoris : une vue de plus, celle des lettres étoilées du compte hors Corbeille
-- et Indésirables. Les autres listes gardent leur définition.
DROP VIEW current_list_threads;
DROP VIEW ranked_list_members;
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
  AND EXISTS(SELECT 1 FROM json_each(r.flags) WHERE lower(value)='\flagged');

CREATE VIEW ranked_list_members AS
SELECT account_id, item, scope, folder_id, uidvalidity, uid, received_at,
       count(*) OVER members AS message_count,
       max(NOT EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\seen')) OVER members AS unread,
       max(EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\flagged')) OVER members AS starred,
       max(has_attachments) OVER members AS attached,
       max(EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\answered')) OVER members AS answered,
       max(EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='$forwarded')) OVER members AS forwarded,
       row_number() OVER (members ORDER BY received_at DESC, folder_id DESC, uidvalidity DESC, uid DESC) AS position
FROM list_members WINDOW members AS (PARTITION BY account_id, item, scope);

CREATE VIEW current_list_threads AS
SELECT account_id, item, scope, folder_id, uidvalidity, uid, received_at,
       message_count, unread, starred, attached, answered, forwarded
FROM ranked_list_members WHERE position=1;

INSERT INTO list_threads SELECT * FROM current_list_threads WHERE scope='favoris';

-- Rôle servi pour chaque dossier. Un seul reçoit les archives : celui que le compte
-- a choisi ou, à défaut, celui que la messagerie annonce.
CREATE VIEW folder_roles AS
SELECT f.id AS folder_id,
       CASE WHEN f.id=a.folder_id THEN 'archive' WHEN f.role='archive' THEN NULL ELSE f.role END AS role
FROM folders f JOIN archive_folders a ON a.account_id=f.account_id;
