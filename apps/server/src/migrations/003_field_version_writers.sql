-- field_versions entries become {"version": n, "by": writer}: the session id of the device
-- whose push changed the field, or "server" for server jobs (ADR 0001). Existing plain-number
-- entries have no known writer, so they count as server changes.
CREATE FUNCTION pg_temp.with_writers(fv jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT coalesce(jsonb_object_agg(
           key,
           CASE WHEN jsonb_typeof(value) = 'number' THEN jsonb_build_object('version', value, 'by', 'server') ELSE value END
         ), '{}'::jsonb)
    FROM jsonb_each(fv)
$$;

UPDATE categories SET field_versions = pg_temp.with_writers(field_versions) WHERE field_versions <> '{}';
UPDATE series SET field_versions = pg_temp.with_writers(field_versions) WHERE field_versions <> '{}';
UPDATE todos SET field_versions = pg_temp.with_writers(field_versions) WHERE field_versions <> '{}';
