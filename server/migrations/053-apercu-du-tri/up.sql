-- L’aperçu d’une lettre en attente de tri la lit par son identifiant, qui commence
-- par son dossier : la vue l’expose désormais.
DROP VIEW screening_letters;
CREATE VIEW screening_letters AS
SELECT m.account_id, m.sender_address, m.folder_id, m.uid, m.uidvalidity, m.thread_id, m.sender_name,
       m.subject, m.snippet, m.received_at,
       NOT EXISTS(SELECT 1 FROM json_each(m.flags) WHERE lower(value)='\seen') AS unread,
       EXISTS(SELECT 1 FROM json_each(m.flags) WHERE lower(value)='\flagged') AS starred,
       m.has_attachments AS attached,
       EXISTS(SELECT 1 FROM json_each(m.flags) WHERE lower(value)='\answered') AS answered,
       EXISTS(SELECT 1 FROM json_each(m.flags) WHERE lower(value)='$forwarded') AS forwarded
FROM messages m
JOIN folders f ON f.id=m.folder_id AND f.uidvalidity=m.uidvalidity AND f.role='inbox'
JOIN inbox_markers b ON b.account_id=m.account_id AND b.uidvalidity=m.uidvalidity
WHERE NOT m.moving;

-- L’aperçu lit aussi une lettre en attente de tri, ou d’un expéditeur refusé : son corps et
-- ses images intégrées seulement. L’ouverture, la galerie et la recherche s’en tiennent aux
-- lettres lisibles.
CREATE VIEW previewable_messages AS
SELECT m.* FROM readable_messages m
UNION ALL
SELECT r.*, f.remote_path FROM routed_messages r
JOIN folders f ON f.id=r.folder_id
WHERE f.role='inbox' AND r.destination IS NULL;
