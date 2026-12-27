import { GraphQLError, GraphQLScalarType, Kind } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import type pg from 'pg';
import type { ReleaseRow } from './db.ts';
import { STEPS, computeStatus, isStepId } from './steps.ts';

const typeDefs = /* GraphQL */ `
  "ISO 8601 date and time with a timezone, for example 2026-12-27T10:00:00Z"
  scalar DateTime

  enum Status {
    planned
    ongoing
    done
  }

  type Step {
    id: ID!
    label: String!
  }

  type ReleaseStep {
    id: ID!
    label: String!
    completed: Boolean!
  }

  type Release {
    id: ID!
    name: String!
    date: DateTime!
    status: Status!
    additionalInfo: String
    steps: [ReleaseStep!]!
  }

  input CreateReleaseInput {
    name: String!
    date: DateTime!
    additionalInfo: String
  }

  type Query {
    "Newest date first. The limit can be 1 to 100."
    releases(limit: Int! = 20, offset: Int! = 0): [Release!]!
    release(id: ID!): Release
    steps: [Step!]!
  }

  type Mutation {
    createRelease(input: CreateReleaseInput!): Release!
    updateAdditionalInfo(id: ID!, additionalInfo: String): Release!
    setStepCompleted(id: ID!, stepId: ID!, completed: Boolean!): Release!
    deleteRelease(id: ID!): Boolean!
  }
`;

const MAX_PAGE_SIZE = 100;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function badInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

function notFound(): GraphQLError {
  return new GraphQLError('Release not found', { extensions: { code: 'NOT_FOUND' } });
}

function parseDate(value: unknown): Date {
  const date = typeof value === 'string' && ISO_DATE_TIME.test(value) ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw badInput('Date must be a valid ISO 8601 date and time with a timezone');
  }
  return date;
}

const DateTime = new GraphQLScalarType({
  name: 'DateTime',
  serialize: (value) => (value as Date).toISOString(),
  parseValue: parseDate,
  parseLiteral: (node) => parseDate(node.kind === Kind.STRING ? node.value : null),
});

function cleanText(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

export function createApp(pool: pg.Pool, corsOrigin?: string) {
  async function updateOne(id: string, sql: string, params: unknown[]): Promise<ReleaseRow> {
    if (!UUID.test(id)) throw notFound();
    const { rows } = await pool.query<ReleaseRow>(sql, [id, ...params]);
    if (!rows[0]) throw notFound();
    return rows[0];
  }

  const resolvers = {
    DateTime,
    Release: {
      status: (row: ReleaseRow) => computeStatus(row.completed_steps),
      additionalInfo: (row: ReleaseRow) => row.additional_info,
      steps: (row: ReleaseRow) =>
        STEPS.map((step) => ({ ...step, completed: row.completed_steps.includes(step.id) })),
    },
    Query: {
      steps: () => STEPS,
      releases: async (_: unknown, { limit, offset }: { limit: number; offset: number }) => {
        if (limit < 1 || limit > MAX_PAGE_SIZE) {
          throw badInput(`Limit must be between 1 and ${MAX_PAGE_SIZE}`);
        }
        if (offset < 0) throw badInput('Offset cannot be negative');
        const { rows } = await pool.query<ReleaseRow>(
          'SELECT * FROM releases ORDER BY date DESC, id DESC LIMIT $1 OFFSET $2',
          [limit, offset],
        );
        return rows;
      },
      release: async (_: unknown, { id }: { id: string }) => {
        if (!UUID.test(id)) return null;
        const { rows } = await pool.query<ReleaseRow>('SELECT * FROM releases WHERE id = $1', [id]);
        return rows[0] ?? null;
      },
    },
    Mutation: {
      createRelease: async (
        _: unknown,
        { input }: { input: { name: string; date: Date; additionalInfo?: string | null } },
      ) => {
        const name = input.name.trim();
        if (!name) throw badInput('Name is required');
        const { rows } = await pool.query<ReleaseRow>(
          'INSERT INTO releases (name, date, additional_info) VALUES ($1, $2, $3) RETURNING *',
          [name, input.date, cleanText(input.additionalInfo)],
        );
        return rows[0];
      },
      updateAdditionalInfo: (
        _: unknown,
        { id, additionalInfo }: { id: string; additionalInfo?: string | null },
      ) =>
        updateOne(id, 'UPDATE releases SET additional_info = $2 WHERE id = $1 RETURNING *', [
          cleanText(additionalInfo),
        ]),
      setStepCompleted: (
        _: unknown,
        { id, stepId, completed }: { id: string; stepId: string; completed: boolean },
      ) => {
        if (!isStepId(stepId)) throw badInput('Unknown step');
        // A single statement, so two quick clicks cannot overwrite each other.
        return updateOne(
          id,
          `UPDATE releases
           SET completed_steps = array_remove(completed_steps, $2)
             || CASE WHEN $3::boolean THEN ARRAY[$2]::text[] ELSE '{}'::text[] END
           WHERE id = $1 RETURNING *`,
          [stepId, completed],
        );
      },
      deleteRelease: async (_: unknown, { id }: { id: string }) => {
        if (!UUID.test(id)) return false;
        const { rowCount } = await pool.query('DELETE FROM releases WHERE id = $1', [id]);
        return rowCount === 1;
      },
    },
  };

  return createYoga({
    schema: createSchema({ typeDefs, resolvers }),
    // The default also logs every request, which costs CPU. Errors are still logged.
    logging: 'warn',
    cors: { origin: corsOrigin || '*', methods: ['GET', 'POST', 'OPTIONS'] },
  });
}
