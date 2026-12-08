-- Chaque destinataire garde la réponse SMTP à son RCPT TO, et un échec sa classe.
ALTER TABLE outbox ADD COLUMN responses TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(responses));
ALTER TABLE outbox ADD COLUMN failure TEXT
    CHECK (failure IN ('identification','destinataire','taille','temporaire','definitive'));
-- Une erreur temporaire repousse le prochain essai, de plus en plus loin.
ALTER TABLE outbox ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbox ADD COLUMN next_attempt INTEGER NOT NULL DEFAULT 0;
-- Trace de la tentative : la lettre est partie vers le relais. Sans réponse, l’envoi est à vérifier.
ALTER TABLE outbox ADD COLUMN data_sent INTEGER NOT NULL DEFAULT 0 CHECK (data_sent IN (0,1));
-- La liste des envois montre l’objet et la date, même après le classement.
ALTER TABLE outbox ADD COLUMN subject TEXT NOT NULL DEFAULT '';
ALTER TABLE outbox ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
