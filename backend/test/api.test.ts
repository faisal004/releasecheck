import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { createPool, createTables } from '../src/db.ts';
import { STEPS } from '../src/steps.ts';

const url =
  process.env.DATABASE_URL ?? 'postgres://releasecheck:releasecheck@localhost:5433/releasecheck';

// Tests run in their own temporary schema, so real releases are never touched.
const schema = `test_${process.pid}_${Date.now()}`;
const admin = createPool(url);
const pool = createPool(url, `-c search_path=${schema}`);
const app = createApp(pool);

const FIELDS = 'id name date status additionalInfo steps { id completed }';

async function gql(query: string, variables: Record<string, unknown> = {}) {
  const response = await app.fetch('http://test/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  return (await response.json()) as { data?: any; errors?: { message: string }[] };
}

function create(input: Record<string, unknown>) {
  return gql(
    `mutation ($input: CreateReleaseInput!) { createRelease(input: $input) { ${FIELDS} } }`,
    { input },
  );
}

async function createId(): Promise<string> {
  const { data } = await create({ name: 'Version 1', date: '2026-12-27T10:00:00Z' });
  return data.createRelease.id;
}

function setStep(id: string, stepId: string, completed: boolean) {
  return gql(
    `mutation ($id: ID!, $stepId: ID!, $completed: Boolean!) {
      setStepCompleted(id: $id, stepId: $stepId, completed: $completed) { ${FIELDS} }
    }`,
    { id, stepId, completed },
  );
}

before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await createTables(pool);
});

beforeEach(async () => {
  await pool.query('DELETE FROM releases');
});

after(async () => {
  await pool.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});

test('creates and lists a release', async () => {
  const { data } = await create({
    name: ' Version 1 ',
    date: '2026-12-27T10:00:00Z',
    additionalInfo: 'Notes',
  });
  const { id, steps, ...rest } = data.createRelease;
  assert.deepEqual(rest, {
    name: 'Version 1',
    date: '2026-12-27T10:00:00.000Z',
    status: 'planned',
    additionalInfo: 'Notes',
  });
  assert.deepEqual(steps, STEPS.map((step) => ({ id: step.id, completed: false })));
  const list = await gql(`{ releases { ${FIELDS} } }`);
  assert.deepEqual(list.data.releases, [data.createRelease]);
});

test('returns releases in pages, newest date first', async () => {
  for (let day = 1; day <= 25; day++) {
    const date = `2027-01-${String(day).padStart(2, '0')}T10:00:00Z`;
    await create({ name: `Day ${day}`, date });
  }
  const names = async (args: string) =>
    (await gql(`{ releases${args} { name } }`)).data.releases.map((r: { name: string }) => r.name);
  const newestFirst = Array.from({ length: 25 }, (_, index) => `Day ${25 - index}`);
  assert.deepEqual(await names(''), newestFirst.slice(0, 20));
  assert.deepEqual(await names('(limit: 3)'), newestFirst.slice(0, 3));
  assert.deepEqual(await names('(offset: 20)'), newestFirst.slice(20));
  assert.deepEqual(await names('(offset: 25)'), []);
});

test('rejects page sizes and offsets out of range', async () => {
  for (const args of ['limit: 0', 'limit: 101', 'offset: -1']) {
    const { errors } = await gql(`{ releases(${args}) { id } }`);
    assert.match(errors?.[0]?.message ?? '', /^(Limit|Offset)/);
  }
});

test('rejects a blank name and an invalid date', async () => {
  const blank = await create({ name: '  ', date: '2026-12-27T10:00:00Z' });
  assert.deepEqual(blank.errors?.[0]?.message, 'Name is required');
  const invalid = await create({ name: 'Version 1', date: 'tomorrow' });
  assert.match(invalid.errors?.[0]?.message ?? '', /valid ISO 8601/);
  assert.deepEqual((await gql('{ releases { id } }')).data.releases, []);
});

test('status follows the steps', async () => {
  const id = await createId();
  let release;
  for (const [index, step] of STEPS.entries()) {
    release = (await setStep(id, step.id, true)).data.setStepCompleted;
    assert.deepEqual(release.status, index === STEPS.length - 1 ? 'done' : 'ongoing');
  }
  for (const step of STEPS) release = (await setStep(id, step.id, false)).data.setStepCompleted;
  assert.deepEqual(release.status, 'planned');
});

test('simultaneous step changes are all kept', async () => {
  const id = await createId();
  await Promise.all(STEPS.map((step) => setStep(id, step.id, true)));
  const { data } = await gql('query ($id: ID!) { release(id: $id) { status } }', { id });
  assert.deepEqual(data.release.status, 'done');
});

test('rejects an unknown step and an unknown release', async () => {
  const id = await createId();
  assert.deepEqual((await setStep(id, 'nope', true)).errors?.[0]?.message, 'Unknown step');
  const missing = await setStep(crypto.randomUUID(), STEPS[0].id, true);
  assert.deepEqual(missing.errors?.[0]?.message, 'Release not found');
});

test('updates and clears additional info', async () => {
  const id = await createId();
  const mutation = `mutation ($id: ID!, $info: String) {
    updateAdditionalInfo(id: $id, additionalInfo: $info) { additionalInfo }
  }`;
  const updated = await gql(mutation, { id, info: 'Ship it' });
  assert.deepEqual(updated.data.updateAdditionalInfo.additionalInfo, 'Ship it');
  const cleared = await gql(mutation, { id, info: '' });
  assert.equal(cleared.data.updateAdditionalInfo.additionalInfo, null);
});

test('deletes a release once', async () => {
  const id = await createId();
  const mutation = 'mutation ($id: ID!) { deleteRelease(id: $id) }';
  assert.deepEqual((await gql(mutation, { id })).data.deleteRelease, true);
  assert.deepEqual((await gql(mutation, { id })).data.deleteRelease, false);
  assert.deepEqual((await gql('{ releases { id } }')).data.releases, []);
});
