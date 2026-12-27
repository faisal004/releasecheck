import express from 'express';
import { createApp } from './app.ts';
import { createPool, createTables } from './db.ts';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');
const port = Number(process.env.PORT ?? 4000);

const pool = createPool(databaseUrl);
await createTables(pool);

const app = express();
app.disable('x-powered-by');
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});
app.use('/graphql', createApp(pool, process.env.CORS_ORIGIN));

const server = app.listen(port, (error) => {
  if (error) throw error;
  console.log(`GraphQL API ready at http://localhost:${port}/graphql`);
});

process.once('SIGTERM', () => {
  server.close(() => void pool.end());
});
