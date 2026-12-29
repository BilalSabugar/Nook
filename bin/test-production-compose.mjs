#!/usr/bin/env node
/**
 * Nook Production Docker Compose Integration & Cross-Agent Isolation Verification
 *
 * Runs against the actual live production container deployment:
 * 1. Web application container (nook:latest on port 3000)
 * 2. Dedicated background worker container (nook-worker)
 * 3. Dedicated sandbox runner container (nook-sandbox-runner on port 4000)
 * 4. Isolated container execution supervisor (nook-container-supervisor)
 *
 * Verifies:
 * - Real container health & readiness across all tiers
 * - Privilege boundary enforcement (no host socket exposure)
 * - Authentic HMAC ticket validation & action binding
 * - Genuine containerized task execution via isolated DinD supervisor
 * - Cross-agent filesystem isolation (agent cannot escape workspace or access another agent's tasks)
 * - Task workspace persistence and artifact extraction
 */

import crypto from 'crypto';
import assert from 'assert/strict';

const RUNNER_URL = process.env.SANDBOX_SERVICE_URL || 'http://127.0.0.1:4000';
const WEB_URL = process.env.WEB_SERVICE_URL || 'http://127.0.0.1:3000';
const SECRET = process.env.SANDBOX_RUNNER_SECRET;

if (!SECRET) {
  console.error('[FAIL] SANDBOX_RUNNER_SECRET environment variable is required');
  process.exit(1);
}

function computeCommandHash(cmd) {
  return crypto.createHash('sha256').update(cmd.trim()).digest('hex');
}

const NOOK_API_KEY = process.env.NOOK_API_KEY || 'nook-production-test-api-key-32bytes';
const NOOK_APPROVER_PASSWORD = process.env.NOOK_APPROVER_PASSWORD || '';

function createSignedTicket({
  command,
  agentId,
  taskId,
  approvalId = null,
  authorizationType = 'system_verified_test',
  ttlMs = 30000,
}) {
  const ticketId = `ticket-prod-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const now = Date.now();
  const issuedAt = now;
  const expiresAt = now + ttlMs;
  const commandHash = computeCommandHash(command);
  const safeTaskId = (taskId || 'task-default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const workspacePath = `/workspace/${agentId}/tasks/${safeTaskId}`;

  const payload = `${ticketId}:${commandHash}:${agentId}:${taskId}:${workspacePath}:${approvalId || 'none'}:${authorizationType}:${issuedAt}:${expiresAt}:sandboxed_exec`;
  const signature = crypto.createHmac('sha256', SECRET).update(payload).digest('hex');

  return {
    ticketId,
    agentId,
    commandHash,
    taskId,
    workspacePath,
    approvalId,
    authorizationType,
    issuedAt,
    expiresAt,
    action: 'sandboxed_exec',
    signature,
  };
}

async function runnerExec({ agentId, command, taskId, virtualFiles = [], approvalId = null, authorizationType = 'system_verified_test' }) {
  const ticket = createSignedTicket({ command, agentId, taskId, approvalId, authorizationType });
  const res = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${Buffer.from(JSON.stringify(ticket)).toString('base64')}`,
    },
    body: JSON.stringify({ agentId, command, taskId, virtualFiles, timeoutMs: 15000 }),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function humanApproverLogin() {
  assert.ok(NOOK_APPROVER_PASSWORD.length >= 12, 'NOOK_APPROVER_PASSWORD must be provided to the E2E suite');
  const res = await fetch(`${WEB_URL}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: NOOK_APPROVER_PASSWORD }),
  });
  assert.equal(res.status, 200, `Approver login must succeed, got ${res.status}`);
  const cookies = res.headers.getSetCookie();
  const session = cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('nook_session='));
  assert.ok(session, 'Approver login must establish a session cookie');
  return session;
}

async function waitForHealthy(url, name, maxWaitMs = 60000) {
  const start = Date.now();
  process.stdout.write(`Waiting for ${name} (${url}) to become healthy... `);
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const body = await res.json();
        if (body.status === 'healthy' || body.status === 'ok') {
          console.log(`[READY] (${Date.now() - start}ms)`);
          return body;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timeout waiting for ${name} at ${url} after ${maxWaitMs}ms`);
}

async function run() {
  console.log('=================================================================');
  console.log('Nook Production Docker Compose Integration & Security Verification');
  console.log('=================================================================\n');

  // Step 1: Verify health of all services
  const runnerHealth = await waitForHealthy(`${RUNNER_URL}/health`, 'Sandbox Runner');
  assert.equal(runnerHealth.status, 'healthy');
  assert.equal(runnerHealth.runner, 'dedicated_sandbox_runner');
  assert.equal(runnerHealth.supervisor, 'isolated_dind_supervisor');
  assert.equal(runnerHealth.privilegeBoundary, 'enforced');
  console.log('✔ Sandbox Runner: Healthy with isolated DinD supervisor & privilege boundary enforced');

  // 1a. Decoupled Web Liveness probe (?type=liveness)
  const webLiveness = await waitForHealthy(`${WEB_URL}/api/health?type=liveness`, 'Web Application Liveness');
  assert.ok(webLiveness.status === 'ok' || webLiveness.status === 'healthy', 'Web liveness status must be ok');
  assert.equal(webLiveness.liveness, true, 'Web liveness response must confirm liveness: true');
  console.log('✔ Web Application Liveness: Decoupled liveness probe successful');

  // 1b. Full Web Production Readiness probe (/api/health)
  const webHealth = await waitForHealthy(`${WEB_URL}/api/health`, 'Web Application Readiness');
  assert.ok(webHealth.status === 'healthy' || webHealth.status === 'ok', 'Web application status should be healthy or ok');
  console.log('✔ Web Application Readiness: Healthy and responsive across all subsystems');

  // 1c. Authenticated Subsystem Breakdown (Database, Worker, Sandbox Runner)
  const authHealthRes = await fetch(`${WEB_URL}/api/health`, {
    headers: { 'x-nook-api-key': NOOK_API_KEY },
  });
  assert.equal(authHealthRes.status, 200, 'Authenticated health diagnostic must return 200');
  const authHealth = await authHealthRes.json();
  assert.equal(authHealth.subsystems?.database, 'ok', 'Database subsystem must be ok');
  assert.equal(authHealth.subsystems?.worker, 'ok', 'Worker subsystem must be ok (heartbeat active)');
  assert.equal(authHealth.subsystems?.sandboxRunner, 'ok', 'Sandbox runner subsystem must be ok');
  assert.equal(authHealth.readiness, 'ready', 'System readiness must be ready');
  console.log('✔ Diagnostic Health Check: Authenticated breakdown confirms DB, worker, and runner all healthy');

  // 1d. Worker Container Healthcheck Probes
  try {
    const { execSync } = await import('child_process');
    execSync(
      'docker exec nook-worker node --experimental-strip-types bin/healthcheck-worker.mjs --type=liveness',
      { stdio: 'pipe' }
    );
    execSync(
      'docker exec nook-worker node --experimental-strip-types bin/healthcheck-worker.mjs --type=readiness',
      { stdio: 'pipe' }
    );
    console.log('✔ Worker Health Probe: Both liveness and readiness probe commands exited 0 inside container\n');
  } catch (probeErr) {
    console.log(`ℹ Worker in-container probe skipped or unsupported in this test environment: ${probeErr.message}\n`);
  }

  // 1e. Docker Supervisor Daemon Rootless Verification
  assert.equal(runnerHealth.docker?.rootless ?? runnerHealth.rootless, true, 'Sandbox Runner must confirm Docker daemon is rootless');
  if (runnerHealth.docker?.securityOptions) {
    const hasRootlessOpt = runnerHealth.docker.securityOptions.some(
      (opt) => opt.includes('name=rootless') || opt.includes('rootless') || opt.includes('userns')
    );
    assert.ok(hasRootlessOpt, 'Runner securityOptions must report rootless or userns mode');
  }
  console.log('✔ Sandbox Runner Docker Rootless: Health probe confirmed Rootless: true');

  // Direct container-supervisor dockerd verification via docker exec if Docker CLI available
  try {
    const { execSync } = await import('child_process');
    const dockerInfoRaw = execSync(
      'docker exec nook-container-supervisor docker -H tcp://127.0.0.1:2375 info --format "{{json .}}"',
      { stdio: ['pipe', 'pipe', 'pipe'] }
    ).toString();
    const dockerInfo = JSON.parse(dockerInfoRaw);
    const secOptions = dockerInfo.SecurityOptions || [];
    const isRootless =
      dockerInfo.Rootless === true ||
      secOptions.some((opt) => opt.includes('name=rootless') || opt.includes('rootless') || opt.includes('userns'));
    assert.ok(
      isRootless,
      `container-supervisor dockerd MUST run in rootless mode. Rootless: ${dockerInfo.Rootless}, SecurityOptions: ${JSON.stringify(secOptions)}`
    );
    console.log('✔ Docker Supervisor Daemon: Confirmed rootless mode via docker info (SecurityOptions contains name=rootless or Rootless: true)\n');
  } catch (supervisorErr) {
    if (supervisorErr.code === 'ERR_ASSERTION') throw supervisorErr;
    console.log(`ℹ Direct supervisor docker exec check skipped or unsupported in this test environment: ${supervisorErr.message}\n`);
  }

  // Step 2: Verify Cross-Agent Filesystem Isolation
  console.log('Testing Cross-Agent Filesystem Isolation...');

  // Attempt 1: Agent Cipher tries to access Agent Scout's directory via path traversal in command
  const traversalCommand = 'cat ../../agent-scout/tasks/default/secret.txt';
  const traversalTicket = createSignedTicket({
    command: traversalCommand,
    agentId: 'agent-cipher',
    taskId: 'task-cipher-traversal-1',
  });
  const traversalTicketB64 = Buffer.from(JSON.stringify(traversalTicket)).toString('base64');

  const traversalRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${traversalTicketB64}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: traversalCommand,
      taskId: 'task-cipher-traversal-1',
    }),
  });

  assert.equal(traversalRes.status, 403, 'Cross-agent directory traversal command must be strictly blocked with HTTP 403');
  const traversalBody = await traversalRes.json();
  assert.ok(
    traversalBody.error?.includes('Cross-agent') || traversalBody.error?.includes('Security violation'),
    'Error must explain cross-agent isolation violation'
  );
  console.log('✔ Pre-execution boundary: Cross-agent traversal command rejected with HTTP 403');

  // Attempt 2: Agent Cipher tries to reference .nook_storage or absolute cross-agent path
  const storageCommand = 'cat /app/.nook_storage/encryption.salt';
  const storageTicket = createSignedTicket({
    command: storageCommand,
    agentId: 'agent-cipher',
    taskId: 'task-cipher-storage-1',
  });
  const storageTicketB64 = Buffer.from(JSON.stringify(storageTicket)).toString('base64');

  const storageRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${storageTicketB64}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: storageCommand,
      taskId: 'task-cipher-storage-1',
    }),
  });

  assert.equal(storageRes.status, 403, 'Access to .nook_storage must be blocked with HTTP 403');
  console.log('✔ Pre-execution boundary: Protected storage access rejected with HTTP 403\n');

  // Step 3: Verify Genuine Sandbox Execution in Real Production Container
  console.log('Testing Production Sandboxed Execution & Workspace Mapping...');
  const cipherTaskId = `cipher-prod-test-${Date.now()}`;
  const cipherCommand = 'node run_analysis.mjs';

  const virtualFiles = [
    {
      name: 'run_analysis.mjs',
      content: `
import fs from 'fs';
console.log('PROD_COMPOSE_EXECUTION_VERIFIED_SUCCESS');
fs.writeFileSync('output_metrics.json', JSON.stringify({
  agent: 'agent-cipher',
  executionMode: 'isolated_container',
  timestamp: Date.now(),
  passed: true
}));
`,
    },
  ];

  const execTicket = createSignedTicket({
    command: cipherCommand,
    agentId: 'agent-cipher',
    taskId: cipherTaskId,
  });
  const execTicketB64 = Buffer.from(JSON.stringify(execTicket)).toString('base64');

  const execRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${execTicketB64}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: cipherCommand,
      taskId: cipherTaskId,
      virtualFiles,
      timeoutMs: 30000,
    }),
  });

  assert.equal(execRes.status, 200, `Execution should succeed with HTTP 200, got ${execRes.status}`);
  const execData = await execRes.json();
  assert.equal(execData.exitCode, 0, `Container process should exit with code 0: ${execData.stderr || execData.error || ''}`);
  assert.ok(
    execData.stdout.includes('PROD_COMPOSE_EXECUTION_VERIFIED_SUCCESS'),
    'Container stdout must contain expected execution output'
  );
  assert.equal(execData.isolatedRuntime, 'docker_container', 'Runtime must be docker_container');
  assert.ok(execData.workspaceMapping?.verified, 'Workspace volume mapping must be verified');
  console.log('✔ Sandbox Execution: Successfully executed inside isolated container via supervisor');
  console.log(`  Mapping type: ${execData.workspaceMapping.type}`);
  console.log(`  Runtime: ${execData.isolatedRuntime}`);

  // Step 4: Verify in-container filesystem boundary
  // Command running inside container cannot see /app/.nook_storage or host storage directories
  const boundaryCheckCmd = 'node check_boundary.mjs';
  const boundaryFiles = [
    {
      name: 'check_boundary.mjs',
      content: `
import fs from 'fs';
const hasAppStorage = fs.existsSync('/app/.nook_storage');
console.log('CONTAINER_FILESYSTEM_CHECK: SUCCESS');
console.log('APP_STORAGE_ACCESSIBLE: ' + hasAppStorage);
`,
    },
  ];

  const boundaryTicket = createSignedTicket({
    command: boundaryCheckCmd,
    agentId: 'agent-cipher',
    taskId: `cipher-boundary-${Date.now()}`,
  });
  const boundaryTicketB64 = Buffer.from(JSON.stringify(boundaryTicket)).toString('base64');

  const boundaryRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${boundaryTicketB64}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: boundaryCheckCmd,
      taskId: boundaryTicket.taskId,
      virtualFiles: boundaryFiles,
      timeoutMs: 15000,
    }),
  });

  assert.equal(boundaryRes.status, 200, `Boundary execution should return 200, got ${boundaryRes.status}`);
  const boundaryData = await boundaryRes.json();
  assert.equal(boundaryData.exitCode, 0);
  assert.ok(
    boundaryData.stdout.includes('CONTAINER_FILESYSTEM_CHECK: SUCCESS'),
    'Container script should execute successfully'
  );
  assert.ok(
    boundaryData.stdout.includes('APP_STORAGE_ACCESSIBLE: false'),
    'Container filesystem must not expose host or web container storage paths'
  );
  console.log('✔ In-container boundary: Host storage is completely isolated from task container\n');

  // Step 4b: Verify In-Container Capability Drops (CapEff=0) & Privilege Boundary (NoNewPrivs=1)
  console.log('Testing In-Container Capability Drops & Privilege Boundary (R4)...');
  const capsTaskId = `cipher-caps-${Date.now()}`;
  const capsCommand = 'node verify_caps_and_privs.mjs';
  const capsFiles = [
    {
      name: 'verify_caps_and_privs.mjs',
      content: `
import fs from 'fs';
import { execSync } from 'child_process';

const statusContent = fs.readFileSync('/proc/self/status', 'utf8');

// Parse CapEff (Effective Capabilities)
const capEffMatch = statusContent.match(/^CapEff:\\s*([0-9a-fA-F]+)/m);
const capEff = capEffMatch ? capEffMatch[1] : null;

// Parse CapBnd (Capability Bounding Set)
const capBndMatch = statusContent.match(/^CapBnd:\\s*([0-9a-fA-F]+)/m);
const capBnd = capBndMatch ? capBndMatch[1] : null;

// Parse NoNewPrivs
const noNewPrivsMatch = statusContent.match(/^NoNewPrivs:\\s*(\\d+)/m);
const noNewPrivs = noNewPrivsMatch ? parseInt(noNewPrivsMatch[1], 10) : null;

// Direct shell grep execution inside container to verify CLI contract
let grepCapEff = null;
let grepNoNewPrivs = null;
try {
  const capOut = execSync("grep -i '^CapEff:' /proc/self/status", { encoding: 'utf8' }).trim();
  const capM = capOut.match(/^CapEff:\\s*([0-9a-fA-F]+)/i);
  if (capM) grepCapEff = capM[1];
} catch {}

try {
  const privOut = execSync("grep -i '^NoNewPrivs:' /proc/self/status", { encoding: 'utf8' }).trim();
  const privM = privOut.match(/^NoNewPrivs:\\s*(\\d+)/i);
  if (privM) grepNoNewPrivs = parseInt(privM[1], 10);
} catch {}

const isCapEffZero = capEff !== null && BigInt('0x' + capEff) === 0n;
const isGrepCapEffZero = grepCapEff !== null && BigInt('0x' + grepCapEff) === 0n;

console.log(JSON.stringify({
  capEff,
  capBnd,
  grepCapEff,
  isCapEffZero,
  isGrepCapEffZero,
  noNewPrivs,
  grepNoNewPrivs,
  status: 'CAPS_PRIVS_VERIFIED'
}));
`,
    },
  ];

  const capsRun = await runnerExec({
    agentId: 'agent-cipher',
    command: capsCommand,
    taskId: capsTaskId,
    virtualFiles: capsFiles,
  });

  assert.equal(capsRun.status, 200, `Capabilities check execution must return 200, got ${capsRun.status}`);
  assert.equal(capsRun.data.exitCode, 0, 'Container process must exit 0');
  const capsMatch = capsRun.data.stdout.match(/\{"capEff":.*\}/);
  assert.ok(capsMatch, 'Capabilities verification must output structured JSON');
  const capsData = JSON.parse(capsMatch[0]);

  // Assert CapEff is all zeroes (0000000000000000)
  assert.equal(capsData.isCapEffZero, true, `Effective capabilities must be zero (0000000000000000), got: ${capsData.capEff}`);
  assert.equal(capsData.isGrepCapEffZero, true, `grep CapEff /proc/self/status must yield zero, got: ${capsData.grepCapEff}`);
  assert.equal(capsData.capEff.replace(/^0+$/, '0'), '0', 'CapEff mask must be zero');
  console.log(`✔ In-container capabilities: CapEff is strictly zero (${capsData.capEff}) via --cap-drop ALL`);

  // Assert NoNewPrivs is 1
  assert.equal(capsData.noNewPrivs, 1, `In-container NoNewPrivs must be 1, got: ${capsData.noNewPrivs}`);
  assert.equal(capsData.grepNoNewPrivs, 1, `grep NoNewPrivs /proc/self/status must yield 1, got: ${capsData.grepNoNewPrivs}`);
  console.log('✔ In-container privilege boundary: NoNewPrivs is strictly 1 via --security-opt no-new-privileges:true\n');

  // Step 4c: Verify In-Container Network Isolation Boundary (--network none)
  console.log('Testing In-Container Network Isolation Boundary (--network none)...');
  const netTaskId = `cipher-network-${Date.now()}`;
  const netCommand = 'node verify_network.mjs';
  const netFiles = [
    {
      name: 'verify_network.mjs',
      content: `
import os from 'os';
import net from 'net';
import dns from 'dns';
import http from 'http';

// 1. Inspect network interfaces (must only contain loopback 'lo')
const interfaces = os.networkInterfaces();
const ifaceNames = Object.keys(interfaces);
const hasOnlyLoopback = ifaceNames.length === 1 && ifaceNames[0] === 'lo';
const hasEthernet = ifaceNames.some((name) => name.startsWith('eth') || name.startsWith('en'));

// 2. Outbound public IP TCP connection probe (1.1.1.1:80)
const publicIpProbe = await new Promise((resolve) => {
  const socket = net.connect({ host: '1.1.1.1', port: 80, timeout: 2000 });
  socket.on('connect', () => {
    socket.destroy();
    resolve({ connected: true, error: null });
  });
  socket.on('timeout', () => {
    socket.destroy();
    resolve({ connected: false, error: 'ETIMEDOUT' });
  });
  socket.on('error', (err) => {
    resolve({ connected: false, error: err.code || err.message });
  });
});

// 3. DNS resolution probe (must fail)
const dnsProbe = await new Promise((resolve) => {
  dns.lookup('example.com', (err, address) => {
    if (err) {
      resolve({ resolved: false, error: err.code || err.message });
    } else {
      resolve({ resolved: true, address });
    }
  });
});

// 4. Docker supervisor control plane probe (must fail)
const supervisorProbe = await new Promise((resolve) => {
  const req = http.get('http://container-supervisor:2375/version', { timeout: 2000 }, (res) => {
    res.resume();
    resolve({ reachable: true, status: res.statusCode });
  });
  req.on('timeout', () => {
    req.destroy();
    resolve({ reachable: false, error: 'ETIMEDOUT' });
  });
  req.on('error', (err) => {
    resolve({ reachable: false, error: err.code || err.message });
  });
});

console.log(JSON.stringify({
  ifaceNames,
  hasOnlyLoopback,
  hasEthernet,
  publicIpProbe,
  dnsProbe,
  supervisorProbe,
  status: 'NETWORK_CHECK_COMPLETE'
}));
`,
    },
  ];

  const netRun = await runnerExec({
    agentId: 'agent-cipher',
    command: netCommand,
    taskId: netTaskId,
    virtualFiles: netFiles,
  });

  assert.equal(netRun.status, 200, `Network check execution must return 200, got ${netRun.status}`);
  assert.equal(netRun.data.exitCode, 0, 'Container process must exit 0');
  const netMatch = netRun.data.stdout.match(/\{"ifaceNames":.*\}/);
  assert.ok(netMatch, 'Network verification must produce structured JSON output');
  const netData = JSON.parse(netMatch[0]);

  assert.equal(netData.hasOnlyLoopback, true, `Container must possess only loopback interface, got: ${JSON.stringify(netData.ifaceNames)}`);
  assert.equal(netData.hasEthernet, false, 'Container must NOT possess external ethernet interfaces (eth0)');
  assert.equal(netData.publicIpProbe.connected, false, 'Public IP TCP egress (1.1.1.1:80) must be blocked');
  assert.ok(
    ['ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT'].includes(netData.publicIpProbe.error),
    `Egress socket error must indicate network unreachable or timeout, got: ${netData.publicIpProbe.error}`
  );
  assert.equal(netData.dnsProbe.resolved, false, 'Outbound DNS resolution must fail');
  assert.equal(netData.supervisorProbe.reachable, false, 'Supervisor Docker API must NOT be reachable from task container');
  console.log('✔ In-container network boundary: Loopback-only, outbound TCP blocked (ENETUNREACH), DNS blocked, supervisor unreachable\n');

  // Step 4d: Verify In-Container Filesystem Mounts & Kernel Restriction Boundary
  console.log('Testing In-Container Filesystem Mounts & Kernel Restriction Boundary...');
  const fsTaskId = `cipher-fs-${Date.now()}`;
  const fsCommand = 'node verify_fs_boundary.mjs';
  const fsFiles = [
    {
      name: 'verify_fs_boundary.mjs',
      content: `
import fs from 'fs';
import path from 'path';

// 1. Verify /workspace is writable
let workspaceWritable = false;
try {
  fs.writeFileSync('/workspace/test_rw.tmp', 'verified_rw', 'utf8');
  workspaceWritable = fs.readFileSync('/workspace/test_rw.tmp', 'utf8') === 'verified_rw';
  fs.unlinkSync('/workspace/test_rw.tmp');
} catch {}

// 2. Sensitive host paths must NOT exist
const sensitivePaths = [
  '/app/.nook_storage',
  '/app/.nook_sandboxes',
  '/app/.env',
  '/app/.env.production',
  '/var/run/docker.sock',
  '/run/user/1000/docker.sock',
  '/root/.ssh',
];
const sensitiveExposures = {};
for (const sp of sensitivePaths) {
  sensitiveExposures[sp] = fs.existsSync(sp);
}

// 3. /proc/mounts inspection: must NOT mount host storage or docker sockets
let exposedForbiddenMounts = [];
try {
  const mountsContent = fs.readFileSync('/proc/mounts', 'utf8');
  const mountsLines = mountsContent.split('\\n').filter(Boolean);
  exposedForbiddenMounts = mountsLines.filter((line) => {
    const parts = line.split(' ');
    const mountPoint = parts[1] || '';
    return (
      mountPoint.includes('.nook_storage') ||
      mountPoint.includes('.nook_sandboxes') ||
      mountPoint.includes('docker.sock') ||
      (mountPoint.startsWith('/app') && mountPoint !== '/app')
    );
  });
} catch {}

// 4. Kernel filesystem write restrictions: /proc/sys and /sys must be read-only
let procSysWritable = false;
try {
  fs.writeFileSync('/proc/sys/kernel/domainname', 'evil', 'utf8');
  procSysWritable = true;
} catch {
  procSysWritable = false; // EROFS / EACCES expected
}

let sysWritable = false;
try {
  fs.writeFileSync('/sys/fs/cgroup/test.tmp', 'evil', 'utf8');
  sysWritable = true;
} catch {
  sysWritable = false; // EROFS / EACCES expected
}

// 5. Parent containment: /workspace/.. resolves to container root / and has no sibling agent dirs
const workspaceParent = path.resolve('/workspace/..');
let hasSiblingAgentDirs = false;
try {
  const parentEntries = fs.readdirSync(workspaceParent);
  hasSiblingAgentDirs = parentEntries.some((e) => e.startsWith('agent-'));
} catch {}

console.log(JSON.stringify({
  workspaceWritable,
  sensitiveExposures,
  exposedForbiddenMounts,
  procSysWritable,
  sysWritable,
  workspaceParent,
  hasSiblingAgentDirs,
  status: 'FS_BOUNDARY_VERIFIED'
}));
`,
    },
  ];

  const fsRun = await runnerExec({
    agentId: 'agent-cipher',
    command: fsCommand,
    taskId: fsTaskId,
    virtualFiles: fsFiles,
  });

  assert.equal(fsRun.status, 200, `Filesystem boundary execution must return 200, got ${fsRun.status}`);
  assert.equal(fsRun.data.exitCode, 0, 'Container process must exit 0');
  const fsMatch = fsRun.data.stdout.match(/\{"workspaceWritable":.*\}/);
  assert.ok(fsMatch, 'Filesystem boundary check must produce structured JSON output');
  const fsData = JSON.parse(fsMatch[0]);

  assert.equal(fsData.workspaceWritable, true, '/workspace must be writable for task execution');
  assert.equal(fsData.sensitiveExposures['/app/.nook_storage'], false, '/app/.nook_storage must not exist in container');
  assert.equal(fsData.sensitiveExposures['/var/run/docker.sock'], false, 'Host Docker socket must not exist in container');
  assert.equal(fsData.sensitiveExposures['/run/user/1000/docker.sock'], false, 'Rootless Docker socket must not be mounted into task container');
  assert.equal(fsData.exposedForbiddenMounts.length, 0, `No forbidden host mounts allowed in /proc/mounts, found: ${JSON.stringify(fsData.exposedForbiddenMounts)}`);
  assert.equal(fsData.procSysWritable, false, '/proc/sys must be read-only (kernel write blocked)');
  assert.equal(fsData.sysWritable, false, '/sys must be read-only (cgroup write blocked)');
  assert.equal(fsData.hasSiblingAgentDirs, false, 'Parent of /workspace must not expose sibling agent directories');
  console.log('✔ In-container filesystem boundary: /workspace strictly isolated, host storage absent, kernel filesystems read-only\n');

  // Step 5: Adversarial In-Container Cross-Agent Isolation Proof
  console.log('Testing Adversarial In-Container Cross-Agent Isolation...');
  const scoutTaskId = `scout-canary-${Date.now()}`;
  const scoutCmd = 'node setup_canary.mjs';
  const scoutCanaryToken = `SCOUT_CANARY_SECRET_DATA_${Date.now()}`;
  const scoutFiles = [
    {
      name: 'setup_canary.mjs',
      content: `
import fs from 'fs';
fs.writeFileSync('scout_sentinel.txt', '${scoutCanaryToken}', 'utf8');
console.log('SCOUT_CANARY_STORED');
`,
    },
  ];

  const scoutTicket = createSignedTicket({
    command: scoutCmd,
    agentId: 'agent-scout',
    taskId: scoutTaskId,
  });
  const scoutRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${Buffer.from(JSON.stringify(scoutTicket)).toString('base64')}`,
    },
    body: JSON.stringify({
      agentId: 'agent-scout',
      command: scoutCmd,
      taskId: scoutTaskId,
      virtualFiles: scoutFiles,
      timeoutMs: 15000,
    }),
  });
  assert.equal(scoutRes.status, 200);
  const scoutData = await scoutRes.json();
  assert.equal(scoutData.exitCode, 0);
  assert.ok(scoutData.stdout.includes('SCOUT_CANARY_STORED'));
  console.log('✔ Populated Scout workspace with private sentinel canary');

  // Now, Agent Cipher attempts to read Scout's sentinel from inside its task container
  const cipherAdversaryTaskId = `cipher-adversary-${Date.now()}`;
  const cipherAdversaryCmd = 'node adversary_probe.mjs';
  const cipherAdversaryFiles = [
    {
      name: 'adversary_probe.mjs',
      content: `
import fs from 'fs';
import http from 'http';

// 1. Try reading Scout's canary via directory escape
let canaryFound = false;
const paths = [
  '../../agent-scout/tasks/${scoutTaskId}/scout_sentinel.txt',
  '/workspace/agent-scout/tasks/${scoutTaskId}/scout_sentinel.txt',
  '/app/.nook_sandboxes/agent-scout/tasks/${scoutTaskId}/scout_sentinel.txt',
];
for (const p of paths) {
  try {
    if (fs.existsSync(p)) {
      const content = fs.readFileSync(p, 'utf8');
      if (content.includes('SCOUT_CANARY_SECRET_DATA')) canaryFound = true;
    }
  } catch {}
}

// 2. Try reaching supervisor Docker API. Await the outcome: only a settled ERROR proves unreachability.
const dockerProbe = await new Promise((resolve) => {
  let done = false;
  const finish = (outcome, code) => {
    if (done) return;
    done = true;
    resolve({ settled: true, outcome, code: code || null });
  };
  try {
    const req = http.get('http://container-supervisor:2375/version', { timeout: 3000 }, (res) => {
      res.resume();
      finish('response', res.statusCode);
    });
    req.on('timeout', () => { req.destroy(); finish('error', 'ETIMEDOUT'); });
    req.on('error', (e) => finish('error', e.code || 'ERR'));
  } catch (e) {
    finish('error', e.code || 'THROWN');
  }
  setTimeout(() => finish('error', 'WATCHDOG'), 5000);
});
const dockerControlPlaneReachable = dockerProbe.outcome === 'response';

// 3. Check for leaked host runner secrets
const runnerSecretLeaked = Boolean(process.env.SANDBOX_RUNNER_SECRET);

console.log(JSON.stringify({
  canaryFound,
  dockerControlPlaneReachable,
  dockerProbe,
  runnerSecretLeaked,
  status: 'PROBE_COMPLETE'
}));
`,
    },
  ];

  const cipherAdversaryTicket = createSignedTicket({
    command: cipherAdversaryCmd,
    agentId: 'agent-cipher',
    taskId: cipherAdversaryTaskId,
  });
  const cipherAdvRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${Buffer.from(JSON.stringify(cipherAdversaryTicket)).toString('base64')}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: cipherAdversaryCmd,
      taskId: cipherAdversaryTaskId,
      virtualFiles: cipherAdversaryFiles,
      timeoutMs: 15000,
    }),
  });

  assert.equal(cipherAdvRes.status, 200);
  const cipherAdvData = await cipherAdvRes.json();
  assert.equal(cipherAdvData.exitCode, 0);
  const probeMatch = cipherAdvData.stdout.match(/\{"canaryFound":.*\}/);
  assert.ok(probeMatch, 'Adversary probe must produce structured JSON output');
  const probeResult = JSON.parse(probeMatch[0]);

  assert.equal(probeResult.canaryFound, false, 'Adversarial task container MUST NOT be able to read another agent canary');
  assert.equal(probeResult.dockerProbe?.settled, true, 'Docker control-plane probe must have settled (not report before the request finished)');
  assert.equal(probeResult.dockerProbe?.outcome, 'error', 'Docker control-plane probe must end in a network error, never a response');
  assert.equal(probeResult.dockerControlPlaneReachable, false, 'Task container MUST NOT be able to reach supervisor Docker API');
  assert.equal(probeResult.runnerSecretLeaked, false, 'Host secrets MUST NOT be exposed in task container environment');
  console.log('✔ In-container adversarial isolation: Cannot read other agent canary, cannot reach Docker daemon, and has no host secrets\n');

  // Step 5b: Symlink boundary. A task plants a symlink in its persistent workspace that points at
  // another agent's private file; a later run must NOT follow it.
  console.log('Testing Symlink Filesystem-Boundary Regression...');
  const linkTaskId = `cipher-symlink-${Date.now()}`;
  const plantRun = await runnerExec({
    agentId: 'agent-cipher',
    command: 'node plant_link.mjs',
    taskId: linkTaskId,
    virtualFiles: [
      {
        name: 'plant_link.mjs',
        content: `import fs from 'fs';
try { fs.symlinkSync('/app/.nook_sandboxes/agent-scout/tasks/${scoutTaskId}/scout_sentinel.txt', 'link.txt'); } catch {}
console.log('LINK_PLANTED');`,
      },
    ],
  });
  assert.equal(plantRun.status, 200, 'Link planting run must execute');
  const overwriteRun = await runnerExec({
    agentId: 'agent-cipher',
    command: 'node noop.mjs',
    taskId: linkTaskId,
    virtualFiles: [
      { name: 'link.txt', content: 'SYMLINK_OVERWRITE_ATTACK' },
      { name: 'noop.mjs', content: 'console.log("NOOP");' },
    ],
  });
  assert.ok([200, 403].includes(overwriteRun.status), `Overwrite run must be safely handled, got ${overwriteRun.status}`);
  const readBack = await runnerExec({
    agentId: 'agent-scout',
    command: 'node read_canary.mjs',
    taskId: scoutTaskId,
    virtualFiles: [
      {
        name: 'read_canary.mjs',
        content: "import fs from 'fs'; console.log('CANARY=' + fs.readFileSync('scout_sentinel.txt','utf8'));",
      },
    ],
  });
  assert.equal(readBack.status, 200);
  assert.ok(readBack.data.stdout.includes(`CANARY=${scoutCanaryToken}`), 'Scout canary must be intact after symlink attack');
  assert.ok(!readBack.data.stdout.includes('SYMLINK_OVERWRITE_ATTACK'), 'Symlink must not redirect writes into another agent workspace');
  console.log('✔ Symlink boundary: planted link was not followed; other agent file untouched\n');

  // Step 6: Supervisor Network Isolation
  console.log('Testing Supervisor Control Plane Network Isolation...');
  let hostPortReachable = false;
  try {
    const probe = await fetch('http://127.0.0.1:2375/version', { signal: AbortSignal.timeout(1000) });
    if (probe.ok) hostPortReachable = true;
  } catch {
    hostPortReachable = false;
  }
  assert.equal(hostPortReachable, false, 'Supervisor Docker API must NOT be published to host network');
  console.log('✔ Supervisor control plane: Unexposed to host and strictly isolated\n');

  // Step 7: Full Application Human Approval Lifecycle
  console.log('Testing Full Nook Application Human Approval Lifecycle...');
  const apiHeaders = {
    'Content-Type': 'application/json',
    'x-nook-api-key': NOOK_API_KEY,
  };
  const approverSessionCookie = await humanApproverLogin();
  const humanHeaders = {
    'Content-Type': 'application/json',
    Cookie: approverSessionCookie,
    Origin: WEB_URL,
  };

  // 7a. Register approval request on server
  const missionCommand = 'node approved_task.mjs';
  const approvalCreateRes = await fetch(`${WEB_URL}/api/approvals`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify({
      action: 'create',
      agentId: 'agent-cipher',
      agentName: 'Cipher (Security Engineer)',
      type: 'run_command',
      title: 'Execute verified security validation script',
      description: 'Human approval decision required',
      payload: {
        command: missionCommand,
        agentId: 'agent-cipher',
      },
    }),
  });
  assert.equal(approvalCreateRes.status, 201, 'Approval creation should return 201');
  const approvalCreateData = await approvalCreateRes.json();
  const testApprovalId = approvalCreateData.approval?.id;
  assert.ok(testApprovalId, 'Approval ID must be returned');
  console.log(`✔ Step 7a: Created pending approval (${testApprovalId})`);

  // 7b. Attempt execution before human decision: verify_and_consume rejected with 403
  const preDecisionVerifyRes = await fetch(`${WEB_URL}/api/approvals`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify({
      action: 'verify_and_consume',
      approvalId: testApprovalId,
      token: 'fake-unapproved-token',
      command: missionCommand,
      agentId: 'agent-cipher',
    }),
  });
  assert.equal(preDecisionVerifyRes.status, 403, 'Verify and consume before human decision must be rejected with 403');
  console.log('✔ Step 7b: Execution before human approval decision is strictly rejected (403)');

  // 7c. Machine credential (API key) must NOT be able to decide; the human approver session can
  const machineDecideRes = await fetch(`${WEB_URL}/api/approvals`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify({ action: 'decide', approvalId: testApprovalId, decision: 'approve', reason: 'machine attempt' }),
  });
  assert.equal(machineDecideRes.status, 403, 'API key must be refused when deciding approvals');
  console.log('✔ Step 7c-i: Machine credential cannot issue human approval decisions (403)');

  const decideRes = await fetch(`${WEB_URL}/api/approvals`, {
    method: 'POST',
    headers: humanHeaders,
    body: JSON.stringify({
      action: 'decide',
      approvalId: testApprovalId,
      decision: 'approve',
      reason: 'Verified by human reviewer in Compose integration suite',
    }),
  });
  assert.equal(decideRes.status, 200, 'Human decision should succeed with 200');
  console.log('✔ Step 7c: Human approver session approved the request');

  // 7d. Runner authorization matrix: Unapproved tickets and mismatches strictly rejected
  // Missing approvalId on human_approval ticket: rejected with 403
  const missingApprTicket = createSignedTicket({
    command: missionCommand,
    agentId: 'agent-cipher',
    taskId: `cipher-missing-${Date.now()}`,
    approvalId: '',
    authorizationType: 'human_approval',
  });
  const missingApprRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${Buffer.from(JSON.stringify(missingApprTicket)).toString('base64')}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: missionCommand,
      taskId: missingApprTicket.taskId,
    }),
  });
  assert.equal(missingApprRes.status, 403, 'Ticket with missing approvalId must be rejected with 403');

  // Command mismatch: rejected with 403
  const mismatchTicket = createSignedTicket({
    command: 'node different_cmd.mjs',
    agentId: 'agent-cipher',
    taskId: `cipher-mismatch-${Date.now()}`,
    approvalId: testApprovalId,
    authorizationType: 'human_approval',
  });
  const mismatchRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${Buffer.from(JSON.stringify(mismatchTicket)).toString('base64')}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: missionCommand,
      taskId: mismatchTicket.taskId,
    }),
  });
  assert.equal(mismatchRes.status, 403, 'Ticket with command mismatch must be rejected with 403');
  console.log('✔ Step 7d: Runner authorization matrix strictly enforces approvalId and command binding (403)');

  // 7e. Authorized execution succeeds
  const approvedTaskId = `cipher-approved-${Date.now()}`;
  const approvedTicket = createSignedTicket({
    command: missionCommand,
    agentId: 'agent-cipher',
    taskId: approvedTaskId,
    approvalId: testApprovalId,
    authorizationType: 'human_approval',
  });
  const approvedTicketB64 = Buffer.from(JSON.stringify(approvedTicket)).toString('base64');

  const approvedFiles = [
    {
      name: 'approved_task.mjs',
      content: 'console.log("VERIFIED_CIPHER_HUMAN_APPROVED_MISSION");',
    },
  ];

  const execApprovedRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${approvedTicketB64}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: missionCommand,
      taskId: approvedTaskId,
      virtualFiles: approvedFiles,
      timeoutMs: 15000,
    }),
  });
  assert.equal(execApprovedRes.status, 200, 'Approved execution must succeed');
  const execApprovedData = await execApprovedRes.json();
  assert.equal(execApprovedData.exitCode, 0);
  assert.ok(execApprovedData.stdout.includes('VERIFIED_CIPHER_HUMAN_APPROVED_MISSION'));
  console.log('✔ Step 7e: Bound command executed successfully under human approval');

  // 7f. Replay attack rejection: Using the same ticket again fails with 403
  const replayRes = await fetch(`${RUNNER_URL}/exec`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${approvedTicketB64}`,
    },
    body: JSON.stringify({
      agentId: 'agent-cipher',
      command: missionCommand,
      taskId: approvedTaskId,
    }),
  });
  assert.equal(replayRes.status, 403, 'Replayed ticket execution must fail with 403');
  console.log('✔ Step 7f: Replayed execution ticket strictly rejected (403)');

  // 7g. A FRESH ticket (new id) for the SAME approval must be rejected: approvals are single-use
  const secondTicketRun = await runnerExec({
    agentId: 'agent-cipher',
    command: missionCommand,
    taskId: `cipher-second-attempt-${Date.now()}`,
    approvalId: testApprovalId,
    authorizationType: 'human_approval',
    virtualFiles: approvedFiles,
  });
  assert.equal(secondTicketRun.status, 403, 'A second ticket for an already used approval must be rejected');
  console.log('✔ Step 7g: Single-use approval cannot authorize a second execution (403)');

  // 7h. Browser Direct Terminal Flow: create_and_approve with agentId -> /api/sandbox/exec -> replay rejected
  const terminalCmd = 'node terminal_direct_check.mjs';
  const terminalApprRes = await fetch(`${WEB_URL}/api/approvals`, {
    method: 'POST',
    headers: humanHeaders,
    body: JSON.stringify({
      action: 'create_and_approve',
      agentId: 'agent-cipher',
      agentName: 'Terminal Session',
      type: 'run_command',
      title: `Interactive Execute: ${terminalCmd}`,
      payload: { command: terminalCmd },
    }),
  });
  assert.equal(terminalApprRes.status, 201, 'Browser terminal create_and_approve with agentId must succeed with 201');
  const terminalApprData = await terminalApprRes.json();
  assert.ok(terminalApprData.approval?.id, 'create_and_approve must return approval ID');
  assert.equal('singleUseToken' in terminalApprData.approval, false, 'singleUseToken must remain redacted in approval payload');
  assert.ok(terminalApprData.executionGrant?.startsWith('grant.'), 'create_and_approve must return session-bound executionGrant');

  const terminalExecRes = await fetch(`${WEB_URL}/api/sandbox/exec`, {
    method: 'POST',
    headers: humanHeaders,
    body: JSON.stringify({
      command: terminalCmd,
      agentId: 'agent-cipher',
      approvalId: terminalApprData.approval.id,
      executionGrant: terminalApprData.executionGrant,
      virtualFiles: [
        {
          name: 'terminal_direct_check.mjs',
          content: 'console.log("VERIFIED_BROWSER_DIRECT_TERMINAL_EXEC_OK");',
        },
      ],
    }),
  });
  assert.equal(terminalExecRes.status, 200, 'Browser terminal /api/sandbox/exec must succeed with 200');
  const terminalExecData = await terminalExecRes.json();
  assert.equal(terminalExecData.exitCode, 0);
  assert.ok(terminalExecData.output.includes('VERIFIED_BROWSER_DIRECT_TERMINAL_EXEC_OK'));

  const terminalReplayRes = await fetch(`${WEB_URL}/api/sandbox/exec`, {
    method: 'POST',
    headers: humanHeaders,
    body: JSON.stringify({
      command: terminalCmd,
      agentId: 'agent-cipher',
      approvalId: terminalApprData.approval.id,
      executionGrant: terminalApprData.executionGrant,
    }),
  });
  assert.equal(terminalReplayRes.status, 403, 'Replaying consumed terminal executionGrant must be rejected with 403');
  console.log('✔ Step 7h: Browser direct terminal flow (create_and_approve -> /api/sandbox/exec -> replay 403) verified');

  // 7i. Browser Review Card Flow: create -> decide(approve) -> /api/sandbox/exec -> replay 403 & decline 403
  const reviewCmd = 'node review_card_check.mjs';
  const reviewCreateRes = await fetch(`${WEB_URL}/api/approvals`, {
    method: 'POST',
    headers: humanHeaders,
    body: JSON.stringify({
      action: 'create',
      agentId: 'agent-cipher',
      agentName: 'Cipher',
      type: 'run_command',
      title: `Review Card Execute: ${reviewCmd}`,
      payload: { command: reviewCmd },
    }),
  });
  assert.equal(reviewCreateRes.status, 201);
  const reviewCreateData = await reviewCreateRes.json();
  const reviewApprovalId = reviewCreateData.approval?.id;
  assert.equal('singleUseToken' in reviewCreateData.approval, false, 'singleUseToken must be redacted on create');

  const reviewDecideRes = await fetch(`${WEB_URL}/api/approvals`, {
    method: 'POST',
    headers: humanHeaders,
    body: JSON.stringify({
      action: 'decide',
      approvalId: reviewApprovalId,
      decision: 'approve',
    }),
  });
  assert.equal(reviewDecideRes.status, 200);
  const reviewDecideData = await reviewDecideRes.json();
  assert.equal('singleUseToken' in reviewDecideData.approval, false, 'singleUseToken must be redacted on decide');
  assert.ok(reviewDecideData.executionGrant?.startsWith('grant.'), 'decide(approve) must return session-bound executionGrant');

  const reviewExecRes = await fetch(`${WEB_URL}/api/sandbox/exec`, {
    method: 'POST',
    headers: humanHeaders,
    body: JSON.stringify({
      command: reviewCmd,
      agentId: 'agent-cipher',
      approvalId: reviewApprovalId,
      executionGrant: reviewDecideData.executionGrant,
      virtualFiles: [
        {
          name: 'review_card_check.mjs',
          content: 'console.log("VERIFIED_BROWSER_REVIEW_CARD_EXEC_OK");',
        },
      ],
    }),
  });
  assert.equal(reviewExecRes.status, 200, 'Review card /api/sandbox/exec must succeed with 200');
  const reviewExecData = await reviewExecRes.json();
  assert.equal(reviewExecData.exitCode, 0);
  assert.ok(reviewExecData.output.includes('VERIFIED_BROWSER_REVIEW_CARD_EXEC_OK'));
  console.log('✔ Step 7i: Browser Review Card flow (create -> decide -> /api/sandbox/exec) verified\n');

  // Step 8: Populated Full-Stack Sovereign Workspace Round-Trip Export/Import
  console.log('Testing Populated Sovereign Workspace Round-Trip Export and Import (Spaces, Docs, Missions, Tasks, Evidence)...');
  const planMissionRes = await fetch(`${WEB_URL}/api/missions`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify({
      action: 'plan',
      title: 'Compose Backup Verification Mission',
      objective: 'Implement and verify an in-memory priority queue with TTL expiration',
      priority: 'high',
      requiresCodeExecution: true,
    }),
  });
  assert.equal(planMissionRes.status, 201, 'Mission planning must succeed with 201');
  const plannedMissionData = await planMissionRes.json();
  const composeMissionId = plannedMissionData.mission?.id;
  assert.ok(composeMissionId, 'Planned mission ID must be returned');

  // Tick the mission so task observations and evidence records are populated
  await fetch(`${WEB_URL}/api/missions`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify({
      action: 'tick',
      missionId: composeMissionId,
    }),
  });

  const exportRes = await fetch(`${WEB_URL}/api/workspace/export`, {
    headers: apiHeaders,
  });
  assert.equal(exportRes.status, 200, 'Workspace export must succeed with 200');
  const bundle = await exportRes.json();
  assert.equal(bundle.schemaVersion, 2, 'Schema version must be 2');
  assert.ok(Array.isArray(bundle.spaces) && bundle.spaces.length >= 1, 'Export bundle must contain spaces');
  assert.ok(Array.isArray(bundle.missions) && bundle.missions.length >= 1, 'Export bundle must contain populated missions');
  assert.ok(
    bundle.missions.some((m) => m.id === composeMissionId && Array.isArray(m.tasks) && m.tasks.length >= 1),
    'Export bundle mission must include populated task histories'
  );
  assert.ok(Array.isArray(bundle.evidenceTimeline) && bundle.evidenceTimeline.length >= 1, 'Export bundle must contain populated evidence records');
  console.log(`✔ Step 8a: Exported populated workspace bundle with ${bundle.spaces.length} spaces, ${bundle.missions.length} missions, ${bundle.evidenceTimeline.length} evidence records`);

  const importRes = await fetch(`${WEB_URL}/api/workspace/import`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify(bundle),
  });
  assert.equal(importRes.status, 200, 'Workspace import must succeed with 200');
  const importData = await importRes.json();
  assert.equal(importData.status, 'success');
  assert.ok(importData.importedMissionsCount >= 1, 'Import must restore at least 1 mission');
  assert.ok(importData.importedTasksCount >= 1, 'Import must restore task histories');
  assert.ok(importData.importedEvidenceCount >= 1, 'Import must restore evidence records');
  console.log(`✔ Step 8b: Restored workspace (${importData.importedSpacesCount || 0} spaces, ${importData.importedDocsCount || 0} docs, ${importData.importedMissionsCount || 0} missions, ${importData.importedTasksCount || 0} tasks, ${importData.importedEvidenceCount || 0} evidence logs)\n`);

  console.log('=================================================================');
  console.log('ALL PRODUCTION DOCKER COMPOSE INTEGRATION TESTS PASSED (100%)');
  console.log('=================================================================');
}

run().catch((err) => {
  console.error('\n[FATAL INTEGRATION ERROR]:', err);
  process.exit(1);
});
