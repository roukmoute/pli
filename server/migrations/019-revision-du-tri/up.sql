ALTER TABLE account_revisions ADD COLUMN screening_revision INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER cache_screen_added AFTER INSERT ON sender_decisions WHEN NEW.state!='en_attente' BEGIN
    UPDATE account_revisions SET screening_revision=screening_revision+1 WHERE account_id=NEW.account_id;
END;
CREATE TRIGGER cache_screen_updated AFTER UPDATE OF state,destination ON sender_decisions
WHEN (OLD.state,OLD.destination) IS NOT (NEW.state,NEW.destination) BEGIN
    UPDATE account_revisions SET screening_revision=screening_revision+1 WHERE account_id=NEW.account_id;
END;
CREATE TRIGGER cache_screen_deleted AFTER DELETE ON sender_decisions WHEN OLD.state!='en_attente' BEGIN
    UPDATE account_revisions SET screening_revision=screening_revision+1 WHERE account_id=OLD.account_id;
END;
