// Starts the database, API and interface with one command: npm start
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = import.meta.dirname ?? '.';
const FRONTEND = path.join(ROOT, 'frontend');
const HEALTH_URL = 'http://localhost:4000/health';
const DOCKER_WAIT_SECONDS = 180;
const API_WAIT_SECONDS = 60;
const DOCKER_DOWNLOAD = 'https://docs.docker.com/get-started/get-docker/';
const WINDOWS_DOCKER = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Docker/Docker/Docker Desktop.exe');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (message) => console.log(`\n${message}`);

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

/** Runs a command quietly and returns whether it worked. */
const works = (command, args) =>
  spawnSync(command, args, { stdio: 'ignore', timeout: 15_000 }).status === 0;

/** Runs a command, shows its output, and stops everything if it fails. */
function run(command, args, options, problem) {
  if (spawnSync(command, args, { stdio: 'inherit', ...options }).status !== 0) fail(problem);
}

async function waitFor(check, seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(1000);
  }
  return false;
}

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18)) {
    fail(`Node.js 22.18 or later is needed. This is ${process.versions.node}.\nGet it from https://nodejs.org`);
  }
}

const dockerIsRunning = () => works('docker', ['version', '--format', '{{.Server.Version}}']);

function openDocker() {
  if (process.platform === 'darwin') return works('open', ['-a', 'Docker']);
  if (process.platform === 'win32') {
    if (!existsSync(WINDOWS_DOCKER)) return false;
    spawn(WINDOWS_DOCKER, { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  return works('systemctl', ['--user', 'start', 'docker-desktop']);
}

async function startDocker() {
  if (!works('docker', ['--version'])) {
    fail(`Docker is not installed, or its "docker" command is not available.\nInstall Docker Desktop from ${DOCKER_DOWNLOAD}, open it once, then run "npm start" again.`);
  }
  if (!works('docker', ['compose', 'version'])) {
    fail(`Docker Compose is missing. It comes with Docker Desktop: ${DOCKER_DOWNLOAD}`);
  }
  if (dockerIsRunning()) return;
  say('Docker is not running. Opening it…');
  if (!openDocker()) fail('Could not open Docker. Start it yourself, then run "npm start" again.');
  if (!(await waitFor(dockerIsRunning, DOCKER_WAIT_SECONDS))) {
    fail('Docker did not start in time. Check its window for a message, then run "npm start" again.');
  }
}

async function startBackend() {
  say('Starting the database and API…');
  run('docker', ['compose', 'up', '-d', '--build'], { cwd: ROOT }, 'Docker could not start the database and API. The reason is above.');
  const healthy = () => fetch(HEALTH_URL, { signal: AbortSignal.timeout(2000) }).then((response) => response.ok, () => false);
  if (!(await waitFor(healthy, API_WAIT_SECONDS))) {
    fail('The API did not answer. To see why, run: docker compose logs api');
  }
}

function installFrontend() {
  const installed = path.join(FRONTEND, 'node_modules/.package-lock.json');
  const wanted = path.join(FRONTEND, 'package-lock.json');
  if (existsSync(installed) && statSync(installed).mtimeMs >= statSync(wanted).mtimeMs) return;
  say('Installing the interface…');
  // On Windows npm is a script, which only runs through a shell.
  run('npm', ['install'], { cwd: FRONTEND, shell: process.platform === 'win32' }, 'npm install failed. The reason is above.');
}

/** Vite allows one dev server per folder and notes its address in a lock file. */
async function runningFrontend() {
  const locks = path.join(FRONTEND, 'node_modules/.vite/lock');
  if (!existsSync(locks)) return;
  for (const file of readdirSync(locks).filter((name) => name.endsWith('.json'))) {
    try {
      const { command, urls } = JSON.parse(readFileSync(path.join(locks, file), 'utf8'));
      const page = command === 'dev' && (await fetch(urls.local[0], { signal: AbortSignal.timeout(2000) }));
      if (page && (await page.text()).includes('<title>ReleaseCheck</title>')) return urls.local[0];
    } catch {
      // Left behind by a server that has stopped.
    }
  }
}

function startFrontend() {
  say('Ready. API: http://localhost:4000/graphql. Open the "Local" address below.\nCtrl+C stops the interface. "npm stop" stops the API and database.');
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { cwd: FRONTEND, stdio: 'inherit' });
  // Ctrl+C reaches Vite directly. Wait for it to finish instead of leaving first.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => vite.kill());
  vite.on('exit', (code) => process.exit(code ?? 0));
}

checkNode();
await startDocker();
await startBackend();
const address = await runningFrontend();
if (address) {
  say(`Everything is running. Open ${address}`);
} else {
  installFrontend();
  startFrontend();
}
