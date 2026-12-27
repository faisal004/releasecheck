// Changes the size and number of the containers under test, through the Docker API.
import http from 'node:http';
import { availableParallelism, hostname } from 'node:os';

const MB = 1024 * 1024;
const HEALTH_SECONDS = 60;
const SPARE_CORES = 2; // For the load generator and everything else on this computer.

// Sizes and prices from https://render.com/pricing in December 2026, per server and month.
const API_SIZES = [
  { id: 'free', name: 'Free', cpus: 0.1, memory: 512, price: 0, maxServers: 1 },
  { id: 'starter', name: 'Starter', cpus: 0.5, memory: 512, price: 7, maxServers: 8 },
  { id: 'standard', name: 'Standard', cpus: 1, memory: 2048, price: 25, maxServers: 8 },
  { id: 'pro', name: 'Pro', cpus: 2, memory: 4096, price: 85, maxServers: 4 },
];
// Neon publishes the memory of each size, but not the CPU. The CPU is an estimate.
const DB_SIZES = [
  { id: '0.25', name: '0.25 CU', cpus: 0.25, memory: 1024 },
  { id: '0.5', name: '0.5 CU', cpus: 0.5, memory: 2048 },
  { id: '1', name: '1 CU', cpus: 1, memory: 4096 },
  { id: '2', name: '2 CU', cpus: 2, memory: 8192 },
];

export interface Setup {
  api: string;
  servers: number;
  db: string;
}
interface Container {
  id: string;
  url: string;
  cpu: number; // Percent of its limit.
  last?: { used: number; at: number };
}

function docker(method: string, path: string, body?: object): Promise<any> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        socketPath: '/var/run/docker.sock',
        method,
        path,
        headers: body ? { 'content-type': 'application/json' } : {},
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => (text += chunk));
        response.on('error', reject);
        response.on('end', () => {
          const result = text ? JSON.parse(text) : null;
          // 304 means that the container was already started or stopped.
          if (response.statusCode! < 400) resolve(result);
          else reject(new Error(`Docker: ${result?.message ?? response.statusCode}`));
        });
      },
    );
    request.on('error', () => reject(new Error('Docker is not answering')));
    request.end(body && JSON.stringify(body));
  });
}

const find = <T extends { id: string }>(sizes: T[], id: string): T => {
  const size = sizes.find((candidate) => candidate.id === id);
  if (!size) throw new Error('Unknown size');
  return size;
};

const resize = (id: string, size: { cpus: number; memory: number }) =>
  docker('POST', `/containers/${id}/update`, {
    NanoCpus: size.cpus * 1e9,
    Memory: size.memory * MB,
    MemorySwap: size.memory * MB,
  });

async function startServer(id: string): Promise<Container> {
  await docker('POST', `/containers/${id}/start`);
  const { NetworkSettings } = await docker('GET', `/containers/${id}/json`);
  const { IPAddress } = Object.values<any>(NetworkSettings.Networks)[0];
  const origin = `http://${IPAddress}:4000`;
  const end = Date.now() + HEALTH_SECONDS * 1000;
  while (Date.now() < end) {
    const answer = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(5000) }).catch(
      () => null,
    );
    if (answer?.ok) return { id, url: `${origin}/graphql`, cpu: 0 };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`A server did not start within ${HEALTH_SECONDS} seconds`);
}

export class Scaler {
  setup: Setup = { api: 'free', servers: 1, db: '0.25' };
  servers: Container[] = [];
  busy = false;
  #apiIds: string[];
  #db: Container;

  private constructor(apiIds: string[], dbId: string) {
    this.#apiIds = apiIds;
    this.#db = { id: dbId, url: '', cpu: 0 };
  }

  static async connect(): Promise<Scaler> {
    const self = await docker('GET', `/containers/${hostname()}/json`);
    const project = self.Config.Labels['com.docker.compose.project'];
    const filters = JSON.stringify({ label: [`com.docker.compose.project=${project}`] });
    const all: { Id: string; Labels: Record<string, string> }[] = await docker(
      'GET',
      `/containers/json?all=1&filters=${encodeURIComponent(filters)}`,
    );
    const idsOf = (service: string) =>
      all
        .filter(({ Labels }) => Labels['com.docker.compose.service'] === service)
        .sort(
          (a, b) =>
            Number(a.Labels['com.docker.compose.container-number']) -
            Number(b.Labels['com.docker.compose.container-number']),
        )
        .map(({ Id }) => Id);
    const scaler = new Scaler(idsOf('api'), idsOf('db')[0]!);
    await scaler.apply(scaler.setup);
    return scaler;
  }

  async apply(next: Setup): Promise<void> {
    if (this.busy) throw new Error('Still applying the last change');
    const api = find(API_SIZES, next.api);
    const db = find(DB_SIZES, next.db);
    const most = Math.min(api.maxServers, this.#apiIds.length);
    if (next.servers > most) {
      throw new Error(`${api.name} allows up to ${most} ${most === 1 ? 'server' : 'servers'} here`);
    }
    const cores = availableParallelism() - SPARE_CORES;
    if (api.cpus * next.servers + db.cpus > cores) {
      throw new Error(`This needs more than the ${cores} CPU cores this computer can spare`);
    }
    this.busy = true;
    try {
      await Promise.all([
        resize(this.#db.id, db),
        ...this.#apiIds.map((id) => resize(id, api)),
      ]);
      this.setup = { ...this.setup, api: api.id, db: db.id };
      // Traffic leaves a server before it stops, and reaches a new one once it is ready.
      if (this.servers.length > next.servers) this.servers = this.servers.slice(0, next.servers);
      const running = this.servers.length;
      const added = await Promise.all(this.#apiIds.slice(running, next.servers).map(startServer));
      this.servers = [...this.servers, ...added];
      this.setup = { ...this.setup, servers: this.servers.length };
      await Promise.all(
        this.#apiIds.slice(next.servers).map((id) => docker('POST', `/containers/${id}/stop?t=3`)),
      );
    } finally {
      this.busy = false;
    }
  }

  async measure(): Promise<void> {
    const apiCpus = find(API_SIZES, this.setup.api).cpus;
    const dbCpus = find(DB_SIZES, this.setup.db).cpus;
    const read = async (container: Container, cpus: number) => {
      const path = `/containers/${container.id}/stats?stream=false&one-shot=true`;
      const stats = await docker('GET', path);
      const now = { used: stats.cpu_stats.cpu_usage.total_usage, at: performance.now() * 1e6 };
      if (container.last) {
        const share = (now.used - container.last.used) / (now.at - container.last.at) / cpus;
        container.cpu = Math.max(0, Math.min(100, Math.round(share * 100)));
      }
      container.last = now;
    };
    await Promise.all([
      read(this.#db, dbCpus),
      ...this.servers.map((server) => read(server, apiCpus)),
    ]);
  }

  cpu() {
    const total = this.servers.reduce((sum, server) => sum + server.cpu, 0);
    return { api: Math.round(total / this.servers.length), db: this.#db.cpu };
  }

  state() {
    return {
      setup: this.setup,
      busy: this.busy,
      serverCpu: this.servers.map((server) => server.cpu),
      dbCpu: this.#db.cpu,
      sizes: { api: API_SIZES, db: DB_SIZES },
    };
  }
}
