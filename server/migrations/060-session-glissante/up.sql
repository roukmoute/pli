-- Seule une connexion explicitement persistante peut renouveler un cookie durable.
-- Les sessions antérieures gardent leur échéance initiale et leurs attributs de cookie.
CREATE TABLE session_activity (
    token_hash BLOB PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
    idle_seconds INTEGER NOT NULL CHECK (idle_seconds > 0),
    persistent INTEGER NOT NULL CHECK (persistent IN (0, 1))
) STRICT;
