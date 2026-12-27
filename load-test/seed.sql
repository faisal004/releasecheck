INSERT INTO releases (name, date, additional_info, completed_steps)
SELECT 'Version ' || n,
       now() + n * interval '1 day',
       'Notes for version ' || n,
       CASE n % 3 WHEN 0 THEN '{}'::text[] ELSE ARRAY['prs_merged', 'tests_passing'] END
FROM generate_series(1, 200) n
WHERE NOT EXISTS (SELECT 1 FROM releases);

ANALYZE releases;
