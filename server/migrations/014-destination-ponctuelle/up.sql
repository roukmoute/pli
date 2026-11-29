-- Destination donnée à une seule lettre de la boîte de réception. Elle prime sur
-- celle de son expéditeur, sans admettre une lettre que le tri retient encore.
ALTER TABLE messages ADD COLUMN own_destination TEXT
    CHECK (own_destination IN ('reception','flux','justificatifs'));

DROP VIEW routed_messages;
CREATE VIEW routed_messages AS
SELECT m.*, d.state AS screening_state,
       CASE WHEN f.role='inbox' AND m.uidvalidity=b.uidvalidity THEN
           CASE WHEN d.state='accepte' THEN coalesce(m.own_destination,d.destination)
                WHEN d.state IS NULL AND (m.uid<b.uidnext OR m.placed)
                    THEN coalesce(m.own_destination,'reception') END
       END AS destination
FROM messages m
JOIN folders f ON f.account_id=m.account_id AND f.id=m.folder_id AND f.uidvalidity=m.uidvalidity
JOIN inbox_markers b ON b.account_id=m.account_id
LEFT JOIN sender_decisions d ON d.account_id=m.account_id AND d.address=m.sender_address
    AND f.role='inbox' AND m.uidvalidity=b.uidvalidity
    AND ((m.uid>=b.uidnext AND NOT m.placed) OR d.state!='en_attente')
WHERE NOT m.moving;

-- Un changement de destination se règle dans Pli : la messagerie n’a rien à déplacer.
ALTER TABLE operation_kinds ADD COLUMN local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0,1));
INSERT INTO operation_kinds(kind, local) VALUES ('changer_destination',1);
-- Destination demandée par un changement de destination.
ALTER TABLE operations ADD COLUMN own_destination TEXT
    CHECK (own_destination IN ('reception','flux','justificatifs'));
