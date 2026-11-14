-- Accounts & social (PRD Addendum A). Visibility governs what may leave this Mac:
-- 'private' items are never uploaded; 'friends' and 'public' sync when signed in.
ALTER TABLE personal_reviews ADD COLUMN visibility TEXT NOT NULL DEFAULT 'friends'
  CHECK (visibility IN ('private', 'friends', 'public'));
ALTER TABLE custom_lists ADD COLUMN visibility TEXT NOT NULL DEFAULT 'friends'
  CHECK (visibility IN ('private', 'friends', 'public'));

-- Reviews and lists written before accounts existed were promised to be private.
-- Keep them private; only items created from now on default to friends-only.
UPDATE personal_reviews SET visibility = 'private';
UPDATE custom_lists SET visibility = 'private';
