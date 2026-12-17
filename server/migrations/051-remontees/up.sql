-- Lettres envoyées dont le fil remonte en tête de la Réception sans réponse à une date,
-- comme le « Bubble Up » de HEY. La lettre se désigne par son Message-ID, celui de la file
-- d’envoi ; la remontée se décide à la lecture.
CREATE TABLE bubble_ups (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    surfaced_at INTEGER,
    -- La file d’envoi vide ses destinataires une fois la lettre classée : la remontée les
    -- garde pour les montrer.
    recipients TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(recipients)),
    PRIMARY KEY (account_id, message_id)
) STRICT;
