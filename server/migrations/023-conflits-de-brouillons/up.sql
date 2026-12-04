-- Une copie en conflit reste identifiable même après suppression de l’original.
ALTER TABLE drafts ADD COLUMN conflict_of TEXT;
