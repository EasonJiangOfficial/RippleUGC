-- Delete UnifiedVideo rows with fewer than 2 links. A "unified" video
-- with a single link isn't grouping anything cross-platform — it's a
-- leftover from when the other platform's account was disconnected and
-- hard-deleted (its PlatformPost + UnifiedVideoLink cascaded away).
--
-- These dead groups are harmful: the surviving PlatformPost keeps a
-- non-null unifiedVideoLink, so the matcher skips it as "already
-- grouped" and it can never pair when the other account reconnects.
DELETE FROM "UnifiedVideo"
WHERE id IN (
  SELECT uv.id
  FROM "UnifiedVideo" uv
  LEFT JOIN "UnifiedVideoLink" uvl ON uvl."unifiedVideoId" = uv.id
  GROUP BY uv.id
  HAVING COUNT(uvl.id) < 2
);
