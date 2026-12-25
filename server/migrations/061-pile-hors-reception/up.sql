-- Un fil à traiter quitte seulement la liste de Réception. Son dossier,
-- sa destination et ses drapeaux restent intacts pour le retour.
DROP VIEW list_members;
CREATE VIEW list_members AS
SELECT r.account_id, r.thread_id AS item, 'dossier/' || r.folder_id AS scope,
       r.folder_id, r.uidvalidity, r.uid, r.received_at, r.flags, r.has_attachments
FROM routed_messages r JOIN folders f ON f.id=r.folder_id
WHERE f.role IS NOT 'inbox' OR r.destination IS NOT NULL
UNION ALL
SELECT account_id, thread_id, destination, folder_id, uidvalidity, uid, received_at, flags, has_attachments
FROM routed_messages m WHERE destination IS NOT NULL
  AND (destination != 'reception' OR NOT EXISTS (
      SELECT 1 FROM thread_marks t
      WHERE (t.account_id,t.thread_id)=(m.account_id,m.thread_id) AND t.mark='repondre_plus_tard'
  ))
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

-- Recalculer les compteurs et le journal des boîtes déjà équipées.
INSERT INTO list_refresh
SELECT account_id,thread_id FROM thread_marks WHERE mark='repondre_plus_tard';
