-- Prochain UID que le webmail connaissait au dossier d’arrivée quand la première commande
-- de copie ou de déplacement est partie. Après une coupure, une lettre encore dans son
-- dossier a pu y être copiée : sa copie se cherche au-delà, par son Message-ID.
ALTER TABLE operation_messages ADD COLUMN arrival_uidnext INTEGER
    CHECK (arrival_uidnext BETWEEN 1 AND 4294967295);
