-- « Mes fichiers » : les fichiers que chaque compte garde sur le serveur, rangés dans des
-- dossiers. Un fichier vit dans le dossier des fichiers du compte, sous `location` ; sa
-- taille compte dans le quota du compte, avec celle des pièces de ses brouillons.
CREATE TABLE files (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    -- Identifiant stable : il survit au renommage et au déplacement.
    id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dossier', 'fichier')),
    -- Dossier parent ; sans parent, l’entrée est à la racine.
    parent TEXT,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
    -- Change à chaque renommage, déplacement ou remplacement.
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    media_type TEXT,
    size INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
    location TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, id),
    FOREIGN KEY (account_id, parent) REFERENCES files(account_id, id) ON DELETE CASCADE,
    CHECK ((kind = 'fichier') = (location IS NOT NULL AND media_type IS NOT NULL)),
    CHECK (kind = 'fichier' OR size = 0)
) STRICT;

-- Deux entrées d’un même dossier ne portent pas le même nom.
CREATE UNIQUE INDEX files_by_name ON files(account_id, coalesce(parent, ''), name);
CREATE INDEX files_by_parent ON files(account_id, parent);
