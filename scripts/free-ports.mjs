// Frees the project's dev ports before `pnpm dev` starts.
// Runs automatically as the root `predev` script (pnpm runs pre* hooks).
//
// The same ports are used by the Docker stack and by `pnpm dev`, so only one of the two can own them at a time:
// this stops the Docker app containers first (Postgres and Redis stay up, both modes need them), then kills any host
// process left on the ports. `--host-only` skips the Docker step; `pnpm docker:up` uses it before starting the stack.
// Cross-platform: uses netstat/taskkill on Windows, lsof/kill elsewhere.
import { execSync } from 'node:child_process';
import os from 'node:os';

const PORTS = [3000, 3001, 3002, 3003, 3004, 3100, 3200];
const isWin = os.platform() === 'win32';

function pidsOnPort(port) {
  const pids = new Set();
  try {
    if (isWin) {
      // No `-p tcp`: that filters to IPv4 only and misses IPv6 listeners
      // (e.g. Vite binds [::1]:3100). Plain `netstat -ano` covers both stacks.
      const out = execSync('netstat -ano', { encoding: 'utf8' });
      const portRe = new RegExp(':' + port + '(?!\\d)');
      for (const line of out.split('\n')) {
        if (portRe.test(line) && /LISTENING/i.test(line)) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && pid !== '0') pids.add(pid);
        }
      }
    } else {
      const out = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, { encoding: 'utf8' });
      out.split('\n').map((p) => p.trim()).filter(Boolean).forEach((p) => pids.add(p));
    }
  } catch {
    // no listener on this port (or command not found) -> nothing to free
  }
  return pids;
}

// Docker Desktop's own processes hold the host side of published container
// ports. Killing them takes down the whole engine, not just the container.
const DOCKER_PROC = /^(com\.docker\.|docker|wslrelay|vpnkit)/i;

function processName(pid) {
  try {
    if (isWin) {
      const out = execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: 'utf8' });
      return out.split(',')[0]?.replace(/"/g, '').trim() ?? '';
    }
    return execSync(`ps -p ${pid} -o comm=`, { encoding: 'utf8' }).trim().split('/').pop();
  } catch {
    return '';
  }
}

// The app containers of docker-compose.yml. Postgres and Redis are left running: `pnpm dev` needs them too.
const DOCKER_APPS = ['api-gateway', 'user-service', 'payment-service', 'compliance-service', 'analytics-service', 'enterprise-dashboard', 'admin-dashboard'];

if (!process.argv.includes('--host-only')) {
  try {
    const running = execSync(`docker compose ps --status running -q ${DOCKER_APPS.join(' ')}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (running) {
      execSync(`docker compose stop ${DOCKER_APPS.join(' ')}`, { stdio: 'ignore' });
      console.log('free-ports: stopped the Docker app containers (Postgres and Redis stay up)');
    }
  } catch {
    // Docker is not installed or not running: nothing of ours holds the ports through it.
  }
}

let freed = 0;
let skipped = 0;
for (const port of PORTS) {
  for (const pid of pidsOnPort(port)) {
    const name = processName(pid);
    if (DOCKER_PROC.test(name)) {
      console.log(`free-ports: :${port} is published by Docker (${name}) - skipped; run \`docker compose stop\` to free it`);
      skipped++;
      continue;
    }
    try {
      execSync(isWin ? `taskkill /PID ${pid} /F` : `kill -9 ${pid}`, { stdio: 'ignore' });
      console.log(`free-ports: freed :${port} (killed PID ${pid})`);
      freed++;
    } catch {
      // process may have already exited; ignore
    }
  }
}
if (freed === 0 && skipped === 0) console.log('free-ports: all dev ports already free');
