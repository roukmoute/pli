-- Recyclage du vieux courrier, comme chez HEY : le Flux, une adresse ou un domaine se
-- recyclent après 30 jours, 90 jours ou 2 ans. Sans règle, rien n’est recyclé.
CREATE TABLE recycling_rules (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('flux', 'adresse', 'domaine')),
    target TEXT NOT NULL,
    days INTEGER NOT NULL CHECK (days IN (30, 90, 730)),
    PRIMARY KEY (account_id, kind, target)
) STRICT;

-- Fils exclus du recyclage depuis leur menu.
CREATE TABLE recycling_exclusions (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    PRIMARY KEY (account_id, thread_id)
) STRICT;

-- Lettre d’accueil du recyclage, lue une fois par boîte.
CREATE TABLE recycling_presentations (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    read_at INTEGER NOT NULL
) STRICT;
