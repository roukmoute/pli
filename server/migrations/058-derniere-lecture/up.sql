-- Seule une ouverture explicite dans Pli donne une heure de lecture. Les anciens
-- messages et les drapeaux IMAP ne permettent pas de la reconstituer.
ALTER TABLE messages ADD COLUMN opened_at INTEGER;

-- Même clé en microsecondes dans les pages simples, la fusion et son journal.
-- La date de la lettre reste disponible pour l’affichage et le recyclage.
ALTER TABLE list_threads ADD COLUMN opened_at INTEGER;
ALTER TABLE list_threads ADD COLUMN ordered_at INTEGER
    GENERATED ALWAYS AS (coalesce(opened_at, received_at * 1000000)) VIRTUAL;
DROP INDEX list_page;
CREATE INDEX list_page ON list_threads(account_id, scope, ordered_at DESC, item DESC);

-- La projection survit aux recalculs (étoile, synchronisation des drapeaux...).
-- Une réponse ou une arrivée plus récente reste en tête à sa propre date.
DROP TRIGGER refresh_list_item;
CREATE TRIGGER refresh_list_item AFTER INSERT ON list_refresh BEGIN
    DELETE FROM list_threads WHERE account_id=NEW.account_id AND item=NEW.item;
    INSERT INTO list_threads
        SELECT t.*,
            CASE WHEN NOT t.unread AND t.scope NOT IN ('flux','justificatifs','tri') THEN
                (SELECT max(m.opened_at) FROM messages m
                 WHERE (m.account_id,m.thread_id)=(t.account_id,t.item)
                   AND m.opened_at >= t.received_at * 1000000)
            END
        FROM current_list_threads t WHERE t.account_id=NEW.account_id AND t.item=NEW.item;
    UPDATE account_revisions SET revision=revision+1 WHERE account_id=NEW.account_id;
    DELETE FROM list_refresh WHERE rowid=NEW.rowid;
END;
