UPDATE prebuilt_sites
SET url = 'https://' || pages_project || '.pages.dev'
WHERE pages_project IS NOT NULL
  AND (url LIKE '%.echonotes.top' OR url LIKE '%.echonotes.top/');

UPDATE prebuilt_releases
SET url = 'https://' || pages_project || '.pages.dev'
WHERE pages_project IS NOT NULL
  AND (url LIKE '%.echonotes.top' OR url LIKE '%.echonotes.top/');
