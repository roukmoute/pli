-- Une réponse envoyée depuis « Répondre à la suite » retient le fil qu’elle sort de la
-- pile « Répondre plus tard ». Le fil n’en sort qu’une fois la lettre acceptée par le
-- relais : un refus, un essai repoussé ou un envoi à vérifier l’y laisse. Un fil mis
-- « De côté » entre-temps y reste.
ALTER TABLE outbox ADD COLUMN release_thread TEXT;

CREATE TRIGGER outbox_releases_thread AFTER UPDATE OF state ON outbox
WHEN NEW.state='accepte' AND OLD.state!='accepte' AND NEW.release_thread IS NOT NULL BEGIN
    DELETE FROM thread_marks
    WHERE (account_id,thread_id,mark)=(NEW.account_id,NEW.release_thread,'repondre_plus_tard');
END;
