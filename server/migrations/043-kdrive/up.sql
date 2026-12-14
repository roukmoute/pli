-- Intégrations de services de fichiers, que l’administration permet ou non. Désactivée, une
-- intégration disparaît du composeur et ses routes refusent.
CREATE TABLE integrations (
    name TEXT PRIMARY KEY CHECK (name IN ('kdrive')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1))
) STRICT;
INSERT INTO integrations(name) VALUES ('kdrive');

-- Liaison d’une boîte à un kDrive : son identifiant, son nom relu à la liaison et le jeton
-- d’API, chiffré sous un contexte propre à la boîte et au service.
CREATE TABLE kdrive_links (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    drive_id INTEGER NOT NULL CHECK (drive_id > 0),
    drive_name TEXT NOT NULL,
    encrypted_token BLOB NOT NULL,
    linked_at INTEGER NOT NULL
) STRICT;
