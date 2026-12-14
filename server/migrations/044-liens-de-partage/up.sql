-- Liens de partage d’un fichier de « Mes fichiers ». Le jeton n’est gardé que haché
-- (SHA-256) : son créateur ne l’a vu qu’une fois, à la création. Un lien ne sert plus
-- après son échéance ou sa révocation ; supprimer le fichier supprime ses liens.
CREATE TABLE share_links (
    account_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    -- Version du fichier à la création du lien.
    file_version INTEGER NOT NULL CHECK (file_version >= 1),
    token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    -- Seul droit d’un lien : télécharger le fichier, pour toute personne qui a le lien.
    access TEXT NOT NULL DEFAULT 'telechargement' CHECK (access IN ('telechargement')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
    revoked_at INTEGER,
    PRIMARY KEY (account_id, id),
    FOREIGN KEY (account_id, file_id) REFERENCES files(account_id, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX share_links_by_file ON share_links(account_id, file_id);
