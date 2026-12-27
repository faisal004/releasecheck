import pg from 'pg';

// The lock lets several servers start at once. It ends with the implicit transaction.
const SCHEMA = `
  SELECT pg_advisory_xact_lock(727001);
  CREATE TABLE IF NOT EXISTS releases (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    name            text        NOT NULL,
    date            timestamptz NOT NULL,
    additional_info text,
    completed_steps text[]      NOT NULL DEFAULT '{}',
    created_at      timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS releases_date_id ON releases (date DESC, id DESC);
`;

export interface ReleaseRow {
  id: string;
  name: string;
  date: Date;
  additional_info: string | null;
  completed_steps: string[];
  created_at: Date;
}

export function createPool(connectionString: string, options?: string): pg.Pool {
  const pool = new pg.Pool({ connectionString, options });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message));
  return pool;
}

export async function createTables(pool: pg.Pool): Promise<void> {
  await pool.query(SCHEMA);
}
