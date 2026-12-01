import pg from "pg";

// Return values in the shapes @todo/core's schemas expect:
// DATE as 'YYYY-MM-DD' (not a JS Date shifted by the host time zone), and
// BIGINT (seq) as a number; the sequence will never pass 2^53.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString });
}
