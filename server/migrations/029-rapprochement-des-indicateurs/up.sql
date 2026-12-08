-- Plus haut MODSEQ déjà rapproché, quand la messagerie annonce CONDSTORE : la
-- reconnexion suivante ne relit que les indicateurs changés depuis.
ALTER TABLE folders ADD COLUMN modseq INTEGER;
