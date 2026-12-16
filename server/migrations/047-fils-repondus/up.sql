-- En Réception, dans Flux et dans Justificatifs, une réponse classée dans Envoyés vaut
-- lecture des lettres reçues avant elle : un fil auquel on a répondu en dernier passe
-- dans « Déjà vus », même si une lettre plus ancienne n’a jamais été dépliée. Il reste
-- nouveau quand une lettre non lue arrive après la réponse, ou quand toutes ses lettres
-- reçues sont non lues, comme après « Marquer comme non lu ».
-- Le fil prend aussi la date de sa lettre la plus récente, réponses comprises, et remonte
-- en tête de sa section. Sa ligne montre toujours la dernière lettre reçue.
-- Les vues par dossier, les Favoris et les piles gardent la date et l’état de leurs
-- propres lettres.
DROP VIEW current_list_threads;
DROP VIEW ranked_list_members;
CREATE VIEW ranked_list_members AS
SELECT account_id, item, scope, folder_id, uidvalidity, uid, received_at,
       count(*) OVER members AS message_count,
       max(NOT EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\seen')) OVER members AS unread,
       min(NOT EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\seen')) OVER members AS all_unread,
       max(CASE WHEN NOT EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\seen')
                THEN received_at END) OVER members AS unread_at,
       max(EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\flagged')) OVER members AS starred,
       max(has_attachments) OVER members AS attached,
       max(EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\answered')) OVER members AS answered,
       max(EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='$forwarded')) OVER members AS forwarded,
       row_number() OVER (members ORDER BY received_at DESC, folder_id DESC, uidvalidity DESC, uid DESC) AS position
FROM list_members WINDOW members AS (PARTITION BY account_id, item, scope);

CREATE VIEW current_list_threads AS
SELECT account_id, item, scope, folder_id, uidvalidity, uid,
       max(received_at, coalesce(reponse, 0)) AS received_at,
       message_count,
       unread AND (all_unread OR reponse IS NULL OR unread_at > reponse) AS unread,
       starred, attached, answered, forwarded
FROM (
    SELECT t.*,
           CASE WHEN t.scope IN ('reception','flux','justificatifs') THEN
               (SELECT max(m.received_at) FROM messages m
                JOIN folders f ON (f.id,f.uidvalidity)=(m.folder_id,m.uidvalidity)
                WHERE (m.account_id,m.thread_id)=(t.account_id,t.item)
                  AND f.role='sent' AND NOT m.moving)
           END AS reponse
    FROM ranked_list_members t WHERE t.position=1
);

-- Les fils qui comptent déjà une réponse prennent leur nouvel état et leur nouvelle date.
INSERT INTO list_refresh
SELECT DISTINCT m.account_id, m.thread_id FROM messages m
JOIN folders f ON (f.id,f.uidvalidity)=(m.folder_id,m.uidvalidity)
WHERE f.role='sent';
