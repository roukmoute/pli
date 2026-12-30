-- Seule la création d'une personne après cette migration dépose une invitation.
-- Aucune de ces lettres n'entre dans l'index IMAP ni dans la liste des expéditeurs.
CREATE TABLE welcome_letters (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    topic TEXT NOT NULL,
    received_at INTEGER,
    read_at INTEGER,
    dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
    PRIMARY KEY (account_id, topic),
    CHECK (received_at IS NOT NULL OR (topic = 'bienvenue' AND read_at IS NULL))
) STRICT;

-- Une relecture ne rétablit jamais un conseil déjà retiré ou déjà lu.
CREATE TRIGGER welcome_tips AFTER UPDATE OF read_at ON welcome_letters
WHEN NEW.topic = 'bienvenue' AND OLD.read_at IS NULL AND NEW.read_at IS NOT NULL
BEGIN
    INSERT OR IGNORE INTO welcome_letters(account_id, topic, received_at) VALUES
        (NEW.account_id, 'boites', NEW.read_at),
        (NEW.account_id, 'navigation', NEW.read_at),
        (NEW.account_id, 'tri', NEW.read_at),
        (NEW.account_id, 'suivi', NEW.read_at),
        (NEW.account_id, 'correspondants', NEW.read_at);
END;
