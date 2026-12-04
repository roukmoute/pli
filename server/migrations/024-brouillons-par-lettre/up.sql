CREATE INDEX drafts_by_origin ON drafts(account_id, origin)
    WHERE NOT deleted AND origin IS NOT NULL;
