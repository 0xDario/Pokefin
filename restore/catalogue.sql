-- Everything the site needs from the database, one line each: tables and how many
-- rows they have, columns, constraints, indexes, row level security, rights,
-- functions, triggers, extensions and the settings of the roles. It only reads.
-- Saved with a dump, it shows whether the rebuilt database is the same one
-- (restore/README.md).
WITH
acl(kind, name, owner, rights) AS (
  SELECT CASE c.relkind WHEN 'S' THEN 'sequence' ELSE 'table' END, c.relname::text, c.relowner,
         coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner))
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
  UNION ALL
  SELECT 'column', a.attrelid::regclass || '.' || a.attname, c.relowner, a.attacl
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
   WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL
  UNION ALL
  SELECT 'function', p.oid::regprocedure::text, p.proowner, coalesce(p.proacl, acldefault('f', p.proowner))
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  UNION ALL
  SELECT 'schema', n.nspname::text, n.nspowner, coalesce(n.nspacl, acldefault('n', n.nspowner))
    FROM pg_namespace n WHERE n.nspname = 'public'
  UNION ALL
  SELECT 'new ' || CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences' WHEN 'f' THEN 'functions'
                        ELSE d.defaclobjtype::text END,
         'of ' || d.defaclrole::regrole, d.defaclrole, d.defaclacl
    FROM pg_default_acl d
   WHERE d.defaclnamespace = 'public'::regnamespace AND d.defaclrole::regrole::text <> 'supabase_admin'
),
line(what) AS (
  SELECT format('right: %s %s: %s %s', acl.kind, acl.name,
                CASE a.grantee WHEN 0 THEN 'everybody' ELSE a.grantee::regrole::text END, a.privilege_type)
    FROM acl, aclexplode(acl.rights) a
   WHERE a.grantee <> acl.owner
  UNION ALL
  SELECT format('table: %s, row level security %s, forced %s', c.relname, c.relrowsecurity, c.relforcerowsecurity)
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  UNION ALL
  SELECT format('rows: %s %s', t, (xpath('//n/text()', query_to_xml(format('SELECT count(*) AS n FROM %s', t), true, true, '')))[1])
    FROM (SELECT oid::regclass AS t FROM pg_class
           WHERE relkind = 'r' AND (relnamespace = 'public'::regnamespace OR oid IN ('auth.users'::regclass, 'auth.identities'::regclass))) tables
  UNION ALL
  SELECT format('view: %s %s %s', c.relname, c.reloptions, pg_get_viewdef(c.oid))
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
  UNION ALL
  SELECT format('column: %s.%s %s, not null %s, default %s, identity "%s", generated "%s"', c.relname, a.attname,
                format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
                a.attidentity, a.attgenerated)
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  UNION ALL
  SELECT format('constraint: %s %s %s', conrelid::regclass, conname, pg_get_constraintdef(oid))
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL
  SELECT format('index: %s, valid %s', pg_get_indexdef(i.indexrelid), i.indisvalid)
    FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid WHERE c.relnamespace = 'public'::regnamespace
  UNION ALL
  SELECT format('policy: %s "%s" %s %s to %s using (%s) check (%s)', tablename, policyname, permissive, cmd, roles, qual,
                with_check)
    FROM pg_policies WHERE schemaname = 'public'
  UNION ALL
  SELECT format('function: %s returns %s, %s', p.oid::regprocedure, pg_get_function_result(p.oid),
                md5(pg_get_functiondef(p.oid)))
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
  UNION ALL
  SELECT format('trigger: %s, enabled %s', pg_get_triggerdef(t.oid), t.tgenabled)
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
   WHERE NOT t.tgisinternal AND c.relnamespace IN ('public'::regnamespace, 'auth'::regnamespace)
  UNION ALL
  SELECT format('extension: %s in %s', extname, extnamespace::regnamespace) FROM pg_extension
  UNION ALL
  SELECT format('role: %s %s', s.setrole::regrole, setting)
    FROM pg_db_role_setting s, unnest(s.setconfig) setting
   WHERE s.setrole::regrole::text IN ('anon', 'authenticated', 'service_role', 'authenticator')
)
SELECT regexp_replace(what, '\s+', ' ', 'g') AS line FROM line ORDER BY what COLLATE "C";
