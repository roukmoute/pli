-- Flux d’une boîte, comme The Feed de HEY : la visite précédente place la marque
-- « Nouveau depuis votre dernière visite », et la présentation ne s’ouvre qu’une fois.
CREATE TABLE feed_states (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    visited_at INTEGER,
    presented_at INTEGER
) STRICT;
