// Load generator and dashboard server. Uses only Node.js built-ins.
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import { Scaler } from './scaler.mts';

const PORT = 8089;
const TIMEOUT_MS = 5000; // A visitor gives up after this, which counts as a failure.
const WINDOW_MS = 5000; // Live response times and failures cover the last 5 seconds.
const SETTLE_MS = 5000; // Skipped at the start of each ramp level.
const WARM_UP_MS = 60000; // Not recorded. Node.js is slow until it has optimized busy code.
const SLOW_P95_MS = 1000;
const BROKEN_FAILED_PERCENT = 1;
const MAX_USERS = 20000;
const MAX_POINTS = 1800;
const RUNS_FILE = new URL('./runs.json', import.meta.url);
const PAGE_FILE = new URL('./dashboard.html', import.meta.url);

// ---------- Simulated visitors ----------

const FIELDS = 'id name date status additionalInfo steps { id label completed }';
const QUERIES = {
  list: 'query Releases { releases { id name date status } }',
  view: `query Release($id: ID!) { release(id: $id) { ${FIELDS} } }`,
  step: `mutation SetStep($id: ID!, $stepId: ID!, $completed: Boolean!) {
    setStepCompleted(id: $id, stepId: $stepId, completed: $completed) { ${FIELDS} }
  }`,
  create: 'mutation Create($input: CreateReleaseInput!) { createRelease(input: $input) { id } }',
  delete: 'mutation Delete($id: ID!) { deleteRelease(id: $id) }',
};
type Operation = keyof typeof QUERIES;

const LABELS: Record<Operation, string> = {
  list: 'List releases',
  view: 'View release',
  step: 'Tick step',
  create: 'Create release',
  delete: 'Delete release',
};
const STEPS = ['prs_merged', 'changelog_updated', 'tests_passing', 'github_release'];

const scaler = await Scaler.connect();

interface Visitor {
  number: number;
  run: number;
  active: boolean;
  agent: http.Agent;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pick = <T,>(list: T[]): T => list[Math.floor(Math.random() * list.length)]!;

function post(agent: http.Agent, url: string, body: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      url,
      {
        method: 'POST',
        agent,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', fail);
        response.on('end', () => {
          clearTimeout(timer);
          if (response.statusCode !== 200) return reject(new Error(`Status ${response.statusCode}`));
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString());
            // GraphQL reports errors with status 200.
            if (result.errors?.length) reject(new Error(result.errors[0].message));
            else resolve(result.data);
          } catch {
            reject(new Error('Invalid response'));
          }
        });
      },
    );
    const timer = setTimeout(
      () => request.destroy(new Error(`No answer within ${TIMEOUT_MS / 1000} seconds`)),
      TIMEOUT_MS,
    );
    function fail(error: Error) {
      clearTimeout(timer);
      reject(error);
    }
    request.on('error', fail);
    request.end(body);
  });
}

async function call(visitor: Visitor, operation: Operation, variables: object = {}): Promise<any> {
  const started = performance.now();
  let error = '';
  let data = null;
  // Visitors are spread evenly over the API servers, like behind a load balancer.
  const server = scaler.servers[visitor.number % scaler.servers.length]!;
  try {
    data = await post(visitor.agent, server.url, JSON.stringify({ query: QUERIES[operation], variables }));
  } catch (reason) {
    error = (reason as NodeJS.ErrnoException).code ?? (reason as Error).message;
  }
  if (visitor.run === runId) record(operation, performance.now() - started, error);
  return data;
}

// One visit: open the list, open a release, tick a step. One visit in ten also
// creates a release and deletes it, so the list keeps its size.
async function visit(visitor: Visitor) {
  const data = await call(visitor, 'list');
  await sleep(1000);
  const ids: string[] = (data?.releases ?? [])
    .filter((release: { name: string }) => release.name !== 'Load test')
    .map((release: { id: string }) => release.id);
  if (!ids.length || !visitor.active) return;
  const id = pick(ids);
  await call(visitor, 'view', { id });
  await sleep(1000);
  if (!visitor.active) return;
  await call(visitor, 'step', { id, stepId: pick(STEPS), completed: Math.random() < 0.5 });
  await sleep(1000);
  if (!visitor.active || Math.random() >= 0.1) return;
  const input = { name: 'Load test', date: '2027-01-01T10:00:00Z' };
  const created = await call(visitor, 'create', { input });
  if (created) await call(visitor, 'delete', { id: created.createRelease.id });
}

async function start(visitor: Visitor) {
  await sleep(Math.random() * 1000);
  while (visitor.active) await visit(visitor);
  visitor.agent.destroy();
}

// ---------- Measurements ----------

interface Sample {
  at: number;
  ms: number;
  ok: boolean;
}
interface Level {
  users: number;
  rps: number;
  median: number;
  p95: number;
  failed: number;
  apiCpu: number;
  dbCpu: number;
  result: 'ok' | 'slow' | 'broken';
}
interface Ramp {
  step: number;
  hold: number;
  max: number;
  levelStarted: number;
  samples: Sample[];
  cpu: { api: number; db: number }[];
}

let runId = 0;
let runStarted = 0;
let running = false;
let target = 0;
let spawnRate = 10;
let visitors: Visitor[] = [];
let recent: Sample[] = [];
let completedThisTick = 0;
let points: object[] = [];
let operations = new Map<Operation, { count: number; failed: number; recent: number[] }>();
let errors = new Map<string, number>();
let ramp: Ramp | null = null;
let levels: Level[] = [];
let levelsSetup = scaler.setup;
let generatorBusy = false;
let runs: object[] = await readFile(RUNS_FILE, 'utf8').then(JSON.parse, () => []);

function record(operation: Operation, ms: number, error: string) {
  const sample = { at: Date.now(), ms, ok: !error };
  completedThisTick++;
  recent.push(sample);
  if (ramp && sample.at - ramp.levelStarted > SETTLE_MS) ramp.samples.push(sample);
  const stats = operations.get(operation) ?? { count: 0, failed: 0, recent: [] };
  operations.set(operation, stats);
  stats.count++;
  stats.recent.push(ms);
  if (stats.recent.length > 2000) stats.recent.shift();
  if (error) {
    stats.failed++;
    const key = `${LABELS[operation]}: ${error}`;
    errors.set(key, (errors.get(key) ?? 0) + 1);
  }
}

function summarize(samples: Sample[]) {
  const times = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const at = (share: number) => times[Math.max(0, Math.ceil(times.length * share) - 1)] ?? 0;
  const failed = samples.filter((sample) => !sample.ok).length;
  return {
    median: Math.round(at(0.5)),
    p95: Math.round(at(0.95)),
    failed: samples.length ? (failed / samples.length) * 100 : 0,
  };
}

function state() {
  return {
    running,
    ramping: ramp !== null,
    warmingUp: ramp !== null && Date.now() < ramp.levelStarted,
    progress: ramp && {
      step: ramp.step,
      hold: ramp.hold,
      max: ramp.max,
      left: secondsLeft(ramp),
    },
    target,
    scaler: scaler.state(),
    generatorBusy,
    levels,
    levelsSetup,
    runs,
    operations: [...operations].map(([operation, stats]) => ({
      name: LABELS[operation],
      count: stats.count,
      failed: stats.failed,
      ...percentiles(stats.recent),
    })),
    errors: [...errors].sort((a, b) => b[1] - a[1]).slice(0, 10),
  };
}

// Until recording starts during the warm-up, then until the level ends.
function secondsLeft({ levelStarted, hold }: Ramp) {
  const now = Date.now();
  const end = now < levelStarted ? levelStarted : levelStarted + hold * 1000;
  return Math.max(0, Math.ceil((end - now) / 1000));
}

function percentiles(times: number[]) {
  const { median, p95 } = summarize(times.map((ms) => ({ at: 0, ms, ok: true })));
  return { median, p95 };
}

// ---------- Controls ----------

function begin() {
  runId++;
  running = true;
  runStarted = Date.now();
  recent = [];
  points = [];
  levels = [];
  levelsSetup = scaler.setup;
  operations = new Map();
  errors = new Map();
  completedThisTick = 0;
}

function stop() {
  running = false;
  ramp = null;
  target = 0;
  for (const visitor of visitors) visitor.active = false;
  visitors = [];
}

function adjustVisitors() {
  const change = Math.min(spawnRate, target - visitors.length);
  for (let i = 0; i < change; i++) {
    const visitor = {
      number: visitors.length,
      run: runId,
      active: true,
      agent: new http.Agent({ keepAlive: true, maxSockets: 1 }),
    };
    visitors.push(visitor);
    void start(visitor);
  }
  while (visitors.length > target) visitors.pop()!.active = false;
}

function advanceRamp(now: number) {
  if (!ramp || now - ramp.levelStarted < ramp.hold * 1000) return;
  const { median, p95, failed } = summarize(ramp.samples);
  const result =
    failed > BROKEN_FAILED_PERCENT ? 'broken' : p95 > SLOW_P95_MS ? 'slow' : 'ok';
  const seconds = (now - ramp.levelStarted - SETTLE_MS) / 1000;
  const cpu = ramp.cpu;
  const average = (part: 'api' | 'db') =>
    Math.round(cpu.reduce((sum, sample) => sum + sample[part], 0) / Math.max(1, cpu.length));
  levels.push({
    users: target,
    rps: Math.round((ramp.samples.length / seconds) * 10) / 10,
    median,
    p95,
    failed: Math.round(failed * 10) / 10,
    apiCpu: average('api'),
    dbCpu: average('db'),
    result,
  });
  if (result === 'broken' || target >= ramp.max) return stop();
  target = Math.min(target + ramp.step, ramp.max);
  spawnRate = Math.max(1, Math.ceil(ramp.step / 3));
  ramp.levelStarted = now;
  ramp.samples = [];
  ramp.cpu = [];
}

const clients = new Set<http.ServerResponse>();

function broadcast(point: object | null) {
  const message = `data: ${JSON.stringify(point ? { point, state: state() } : { state: state() })}\n\n`;
  for (const client of clients) client.write(message);
}

// CPU use, and a warning when this load generator is the bottleneck instead of the API.
let lastLoop = performance.eventLoopUtilization();
setInterval(async () => {
  const loop = performance.eventLoopUtilization();
  generatorBusy = performance.eventLoopUtilization(loop, lastLoop).utilization > 0.85;
  lastLoop = loop;
  await scaler.measure().catch(() => {});
  if (ramp && Date.now() - ramp.levelStarted > SETTLE_MS) ramp.cpu.push(scaler.cpu());
  if (!running) broadcast(null);
}, 2000);

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const seconds = (now - lastTick) / 1000;
  lastTick = now;
  if (!running) return;
  recent = recent.filter((sample) => now - sample.at <= WINDOW_MS);
  const point = {
    t: Math.round((now - runStarted) / 1000),
    users: visitors.length,
    rps: Math.round((completedThisTick / seconds) * 10) / 10,
    ...summarize(recent),
  };
  completedThisTick = 0;
  points.push(point);
  if (points.length > MAX_POINTS) points.shift();
  advanceRamp(now);
  if (running) adjustVisitors();
  broadcast(point);
}, 1000);

// ---------- Web server ----------

function whole(value: unknown, min: number, max: number): number {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) throw new Error('Enter a number');
  return Math.min(max, Math.max(min, number));
}

const actions: Record<string, (input: any) => unknown> = {
  '/users': (input) => {
    const users = whole(input.users, 0, MAX_USERS);
    const rate = whole(input.rate, 1, 1000);
    if (ramp) throw new Error('Stop the automatic ramp first');
    if (!running) begin();
    target = users;
    spawnRate = rate;
  },
  '/ramp': (input) => {
    if (scaler.busy) throw new Error('Wait until the servers are ready');
    const first = whole(input.start, 1, MAX_USERS);
    const next = {
      step: whole(input.step, 1, MAX_USERS),
      hold: whole(input.hold, 10, 300),
      max: whole(input.max, first, MAX_USERS),
    };
    stop();
    begin();
    target = first;
    spawnRate = Math.max(1, Math.ceil(first / 3));
    ramp = { ...next, levelStarted: Date.now() + WARM_UP_MS, samples: [], cpu: [] };
  },
  '/stop': stop,
  '/setup': async (input) => {
    if (ramp) throw new Error('Stop the automatic test first');
    const change = scaler.apply({
      api: String(input.api),
      servers: whole(input.servers, 1, 100),
      db: String(input.db),
    });
    broadcast(null);
    await change;
  },
  '/runs': async (input) => {
    const name = String(input.name ?? '').trim().slice(0, 80);
    if (!name) throw new Error('Enter a name');
    if (!levels.length || running) throw new Error('Finish an automatic ramp first');
    runs = [...runs, { name, date: new Date().toISOString(), setup: levelsSetup, levels }];
    await writeFile(RUNS_FILE, `${JSON.stringify(runs, null, 2)}\n`);
  },
};

const server = http.createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      return void response.end(await readFile(PAGE_FILE));
    }
    if (request.method === 'GET' && request.url === '/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      response.write(`data: ${JSON.stringify({ points, state: state() })}\n\n`);
      clients.add(response);
      return void request.on('close', () => clients.delete(response));
    }
    const action = request.method === 'POST' ? actions[request.url ?? ''] : undefined;
    // Requiring JSON stops other websites from sending these requests.
    if (!action || request.headers['content-type'] !== 'application/json') {
      return void response.writeHead(404).end();
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    await action(JSON.parse(Buffer.concat(chunks).toString()));
    const message = `data: ${JSON.stringify({ points, state: state() })}\n\n`;
    for (const client of clients) client.write(message);
    response.end('{}');
  } catch (error) {
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: (error as Error).message }));
  }
});

server.listen(PORT, () => console.log(`Load test dashboard: http://localhost:${PORT}`));
