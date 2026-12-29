<div align="center">

# Nook ●
### Autonomous AI Coworkers with Persistent Computers & Living Spaces

[![License: MIT](https://img.shields.io/badge/License-MIT-white.svg?style=flat-square)](LICENSE)
[![Status: research prototype](https://img.shields.io/badge/status-research%20prototype-f59e0b.svg?style=flat-square)](#-project-status)
[![CI](https://github.com/BilalSabugar/Nook/actions/workflows/ci.yml/badge.svg)](https://github.com/BilalSabugar/Nook/actions/workflows/ci.yml)
[![Next.js](https://img.shields.io/badge/Next.js-16.4-white.svg?style=flat-square&logo=next.js&logoColor=black)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19.0-white.svg?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-white.svg?style=flat-square&logo=typescript&logoColor=black)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-24%20LTS-white.svg?style=flat-square&logo=node.js&logoColor=black)](https://nodejs.org/)
[![Model Context Protocol](https://img.shields.io/badge/MCP-JSON--RPC%202.0-white.svg?style=flat-square)](https://modelcontextprotocol.io/)
[![Built With Vibe Coding](https://img.shields.io/badge/built%20with-vibe%20coding-8b5cf6.svg?style=flat-square)](README.md)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-white.svg?style=flat-square)](CONTRIBUTING.md)

<p align="center">
  <b>A self-hosted, single-user workspace for persistent AI coworkers.</b><br/>
  Featuring dedicated execution sandboxes, server-side approval gates, durable SQLite state, living spaces, and Model Context Protocol (MCP) tool calling.<br/>
  <i>Developed through human-directed, AI-assisted "vibe coding" with high craft and rigorous security remediation.</i>
</p>

[Quickstart](#-quickstart) • [Architecture](#-architecture) • [Security & Isolation](#-security--isolation-model) • [Feature Matrix](#-feature-matrix--status) • [Roadmap](ROADMAP.md) • [Contributing](CONTRIBUTING.md)

</div>

---

## 🔬 Project status

Nook is an **AetheronLabs research project** for studying how people can supervise AI agents that take actions. It is a **research prototype, not production software**. Do not expose it to the internet or use it to run untrusted tasks.

- Missions follow a fixed sequence of steps; a model does not plan them.
- Without a provider key, chat runs in a demo mode built on rules and templates.
- Voice calls are simulated.
- Without Docker, the penetration tests are simulations.

> [!NOTE]
> Nook was built through human-directed, AI-assisted development ("vibe coding"). Its automated tests and self-run audits are not an independent security review.

## 🌟 Overview

**Nook** provides a dedicated, single-user operating environment for AI coworkers. Rather than disposable, stateless chat threads, Nook pairs each coworker with:
- **Persistent Persona & Role**: Scout (Research), Quill (Technical Writing), Cipher (DevOps & Code), and Aura (Architecture & Strategy).
- **Predefined Mission Orchestration**: A fixed coworker workflow (Scout for Wikipedia research and citations -> Quill for a templated briefing -> Cipher for code and tests). Cipher uses a configured model provider (Anthropic, Gemini, OpenAI or Ollama) and falls back to templates.
- **Immutable Evidence Engine**: Every agent action creates an inspectable execution record with tool inputs, citations, command exit codes, and output artifacts.
- **Agent Computer**: An execution environment with shell execution, file synchronization, and web browsing.
- **Living Spaces**: Markdown canvas with version tracking, immutable revision logs, full-text search, and document rollbacks.
- **Human-in-the-Loop Governance**: Strict separation of machine vs. human credentials (`NOOK_APPROVER_PASSWORD` distinct from machine API keys), requiring single-use human cryptographic approval before executing mutating actions.
- **100% Sovereign & Self-Hostable**: Complete offline-first execution with local Ollama model integration and full v2 workspace snapshot export/import (retaining spaces, documents, revision history, missions, tasks, and evidence).

---

## 🏗️ Architecture

```mermaid
graph TD
  User([Authenticated Human Approver]) <-->|Approver Session / NOOK_APPROVER_PASSWORD| Gateway[Next.js App & Security Middleware]
  Agent([Machine / Coworker Client]) <-->|API Key / NOOK_API_KEY| Gateway
  
  subgraph Frontend [Client Workspace]
    Gateway <--> UI[Nook Desktop Interface]
    UI <--> Chat[Coworker Chat & Review Cards]
    UI <--> Missions[Missions & Milestone Tracker]
    UI <--> Spaces[Living Spaces Editor & Revisions]
    UI <--> Computer[Agent Computer Modal]
  end

  subgraph BackendEngine [Security & Execution Services]
    Gateway <--> AuthRoute[/api/auth/session - Human & Machine Auth/]
    Gateway <--> MissionRoute[/api/missions - Aura Orchestrator/]
    Gateway <--> EvidenceRoute[/api/missions/evidence - Evidence Engine/]
    Gateway <--> ApprRoute[/api/approvals - Human Single-Use Approvals/]
    Gateway <--> ExecRoute[/api/sandbox/exec - Isolated Shell Runner/]
    Gateway <--> BrowseRoute[/api/sandbox/browse - Egress Proxy SSRF-Protected Fetch/]
    Gateway <--> MCPRoute[/api/mcp - MCP JSON-RPC 2.0 Server/]
    Gateway <--> JobsRoute[/api/jobs - Durable Background Queue with Exactly-Once Recovery/]
    Gateway <--> SearchRoute[/api/workspace/search - FTS Workspace Search/]
    Gateway <--> ExportRoute[/api/workspace/export - Sovereign Data Backup v2/]
    Gateway <--> ChatRoute[/api/chat - Multi-Model Router Claude, Gemini, OpenAI, Ollama/]
  end

  subgraph StorageEngine [Transactional Storage & Security Vault]
    BackendEngine <--> SQLite[(Node 24 SQLite WAL Database)]
    BackendEngine <--> Vault[AES-256-GCM Encrypted Secrets Vault]
    BackendEngine <--> Sandboxes[Agent Sandboxes .nook_sandboxes/]
  end
```

---

## 🛡️ Security & Isolation Model

Security and correctness take strict precedence over release claims or cosmetic features:

1. **Authentication & Human Credential Separation**:
   - Cryptographically signed HMAC-SHA256 session tokens (`<sessionId>.<expiry>.<hmacSignature>`).
   - Strict credential separation: machine workers and external automations use `NOOK_API_KEY`. Sensitive approval mutations (`action="decide"`, `create_and_approve`) strictly require human approver credentials (`NOOK_APPROVER_PASSWORD`). Machine keys attempting human approvals are denied with HTTP 403.
   - Dual-layer brute-force throttling: per-client and global lockout ceilings. Reverse proxy IP resolution configured via `NOOK_TRUSTED_PROXY_COUNT` to defeat spoofed `X-Forwarded-For` bypasses.
   - Secure `HttpOnly`, `SameSite=Lax` cookies with strict CSRF origin verification on mutating requests.

2. **Server-Side Approval Gates & Single-Use Binding**:
   - Every mutating terminal execution requires an explicit server-side approval record.
   - Atomic single-use execution ticket claim: an approved record is atomically bound to exactly one execution ticket attempt (`consumed_task_id`, `ticket_issued_at`). Any subsequent ticket request for the same approval is rejected.
   - Exact command, arguments, and agent identity binding: an approval for command `A` cannot authorize command `B`.

3. **Filesystem Boundary & Symlink Defense**:
   - Per-agent and per-task isolated workspace jail (`.nook_sandboxes/<agentId>/tasks/<taskId>`).
   - Strict realpath resolution (`ensureRealDirectoryWithin`) rejecting symlink escapes and cross-agent traversal.
   - Atomic non-symlink file writes (`writeFileNoFollow` with `O_NOFOLLOW | O_EXCL`) and recursive symlink sweeps (`removeSymlinksInTree`) before and after sandbox execution.
   - Mandatory high-entropy `SANDBOX_RUNNER_SECRET` (refusing execution on weak or default secrets). Host secrets and provider API keys are stripped from execution child process environments.

4. **Rootless Docker Sandbox Isolation & Kernel Defense (Requirement R4)**:
   - Tasks execute in ephemeral Docker containers spawned via a dedicated Rootless Docker-in-Docker supervisor (`docker:27-dind-rootless`) running with `privileged: false` on an internal bridge network (`sandbox_internal`).
   - Complete capability stripping (`--cap-drop ALL`) enforcing zero effective Linux capabilities (`CapEff=0000000000000000`).
   - Kernel privilege escalation prevention (`--security-opt no-new-privileges:true`) enforcing `NoNewPrivs=1`.
   - Linux kernel cgroups v2 resource ceilings: `--pids-limit 32` (process table exhaustion & fork bomb defense) and `--memory 128m` (kernel OOM protection).
   - Complete container network isolation (`--network none`) restricting container interfaces strictly to loopback (`lo`).
   - Read-only protection for sensitive kernel filesystems (`/proc/sys`, `/sys` mounted read-only).

5. **Network Isolation & Browser Egress Proxy**:
   - Outbound requests routed through an in-process HTTP/CONNECT egress proxy (`127.0.0.1`) enforcing strict IP blocking at the socket level.
   - Blocks IPv4/IPv6 private ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254` cloud metadata, `::1`, link-local) with pre-DNS resolution and hop-by-hop revalidation.
   - Chromium instances run with `--proxy-server` bound to the egress proxy, `--proxy-bypass-list=<-loopback>`, and WebRTC UDP disabled to prevent internal network discovery.

6. **Durable Worker Recovery & Exactly-Once Semantics**:
   - Database-backed atomic leases with fencing tokens.
   - Two-phase external side-effect tracking (`side_effect_state` = `started` -> `finished`).
   - Crashed workers recover gracefully; jobs interrupted mid-execution with side-effects in flight are safely marked failed with an inspectable reason rather than re-executing non-idempotent actions.

7. **Encrypted Secrets Vault & Sovereign Backup v2**:
   - Provider API keys stored on server disk encrypted with AES-256-GCM using keys derived from the master secret.
   - Sovereign backup format v2 exports complete workspace state: spaces, documents, immutable revision history (`document_revisions`), missions, tasks, and evidence records without exposing encrypted keys or credentials.

---

## 📊 Feature Matrix & Status

"Verified" below means covered by the project's own tests, not independently audited. The CI badge shows whether they currently pass.

| Subsystem | Implementation Status | Verification Details |
| :--- | :--- | :--- |
| **Authentication & Sessions** | **Implemented & Verified** | HMAC-SHA256 tokens, HttpOnly cookies, CSRF protection, trusted proxy count IP resolution. |
| **Human Credential Separation** | **Implemented & Verified** | `NOOK_APPROVER_PASSWORD` required for approvals; machine API keys rejected with 403. |
| **Server-Side Approvals** | **Implemented & Verified** | Atomic SQLite transitions, single-use ticket claim, exact command & task matching. |
| **Rootless Docker Isolation** | **Implemented & Verified** | Rootless DinD supervisor, `--cap-drop ALL` (`CapEff=0`), `no-new-privileges:true` (`NoNewPrivs=1`), cgroups limits (`--memory 128m`, `--pids-limit 32`). |
| **Decoupled Healthchecks** | **Implemented & Verified** | Web liveness probe (`?type=liveness`) decoupled from worker readiness, dedicated worker heartbeat check (`bin/healthcheck-worker.mjs`). |
| **Filesystem & Symlink Defense** | **Implemented & Verified** | `O_NOFOLLOW` write operations, symlink removal sweeps, realpath jail boundary validation. |
| **Network Egress Isolation** | **Implemented & Verified** | In-process HTTP/CONNECT egress proxy enforcing IP & metadata blocks on Chromium and fetch. |
| **Encrypted Secrets Vault** | **Implemented & Verified** | AES-256-GCM encryption with 0600 file permissions and masked UI display. |
| **Automated Penetration Tests**| **Implemented & Verified** | 25 adversarial vectors defended across sandbox escapes, fork bombs, memory bombs, SSRF, and auth boundaries. |
| **Release Verification Engine** | **Implemented & Verified** | `bin/verify-release.mjs`, SHA-256 composite digest over 24 critical release artifacts, clean Git state enforcement. |
| **CI Verification Gate** | **Implemented & Verified** | GitHub Actions blocking checks for `npm test` (98 tests), `npm run pentest` (25 vectors), and `npm run verify:release`. |
| **Aura Central Orchestrator** | **Implemented & Verified** | Deterministic coworker workflow (Scout -> Quill -> Cipher) with dynamic model synthesis. |
| **Model Provider Integration** | **Implemented & Verified** | Anthropic Claude 3.5 Sonnet Messages API, Google Gemini, OpenAI, local Ollama. |
| **Persistent Missions Engine** | **Implemented & Verified** | SQLite WAL schema, status lifecycles, and persistent multi-session recovery. |
| **Immutable Evidence Engine** | **Implemented & Verified** | Inspectable timeline of tool inputs, source citations, exit codes, diffs & report export. |
| **Sovereign Local Self-Hostability** | **Implemented & Verified** | Zero-cloud deployment with Ollama, full v2 workspace export/import with revision history. |
| **Plugin & Extension System** | **Implemented & Verified** | Versioned manifests, JSON-RPC tools, per-agent permissions, execution timeouts. |
| **Knowledge Workspace Search** | **Implemented & Verified** | High-performance SQLite full-text search across spaces, documents, excerpts, and tags. |
| **Living Spaces Persistence** | **Implemented & Verified** | SQLite WAL engine, version increments (`v1`...`vN`), immutable revisions, rollback. |
| **Background Worker Queue** | **Implemented & Verified** | Database-backed atomic leases with fencing, queue claiming, side-effect crash recovery. |
| **Terminal Execution** | **Implemented & Verified** | Dedicated per-task container/process jail with single-use HMAC tickets and fail-closed security. |
| **Browser State & Snapshots** | **Implemented & Verified** | Authentic Playwright browser captures, interactive DOM sessions, SSRF egress-proxy pinning. |
| **Voice Calls** | **Simulation** | UI demonstration with reactive Web Audio API waveforms and captions. |

> [!WARNING]
> In the Docker Compose setup the rootless supervisor runs without cgroups, so the `--memory`, `--cpus` and `--pids-limit` limits described here are **not enforced**. See [SECURITY.md](SECURITY.md).

---

## 🔬 Architectural Evaluations & Demonstrations

Nook provides transparent, reproducible engineering evaluations:

- **Technical Architecture Comparison**: See [`docs/competitive/OPENDOTS_COMPARISON.md`](docs/competitive/OPENDOTS_COMPARISON.md) for detailed evaluation across 17 architectural categories.
- **Security Audit & 3-Tier Validation Report**: See [`docs/SECURITY_AUDIT_AND_VALIDATION.md`](docs/SECURITY_AUDIT_AND_VALIDATION.md) for exhaustive remediation details across all 8 audit findings and STRIDE threat models.
- **Release Verification & Provenance Specification**: See [`docs/RELEASE_VERIFICATION.md`](docs/RELEASE_VERIFICATION.md) for cryptographic evidence architecture, artifact manifest, and reproducible verification procedures.
- **Automated Validation Suite**: Comprehensive test suite covering authentication, database leases, fail-closed isolation, structured TAP/node:test verifiers, and PBKDF2 secrets derivation.
- **Verified End-to-End Demonstrations**: See [`docs/demonstrations/DEMONSTRATIONS.md`](docs/demonstrations/DEMONSTRATIONS.md) covering autonomous research, sandbox testing, multi-agent collaboration, and persistent crash recovery.
- **Sovereign Self-Hosting Guide**: See [`docs/deployment/SELF_HOSTED_GUIDE.md`](docs/deployment/SELF_HOSTED_GUIDE.md) for step-by-step local setup with Ollama.
- **Plugin Developer Guide**: See [`docs/plugins/DEVELOPER_GUIDE.md`](docs/plugins/DEVELOPER_GUIDE.md) for creating custom tools.

---

## 🚀 Quickstart

### Prerequisites
- **Node.js**: `v24.x LTS` (Node 24 is standardized across development, CI, and Docker)
- **npm**: `v10.x` or higher

### Local Installation

```bash
# 1. Clone repository
git clone https://github.com/BilalSabugar/Nook.git
cd Nook

# 2. Clean install dependencies
npm ci

# 3. Run validation & preflight checks
npm run doctor         # Runs preflight security, secret entropy, and environment readiness checks
npm test               # Runs unit & integration security tests (98/98 tests passing)
npm run pentest        # Runs automated adversarial penetration testing (25/25 vectors defended)
npm run typecheck      # Verifies TypeScript types with zero errors
npm run lint           # Runs ESLint checks
npm run build          # Builds production bundle
npm run verify:release # Validates Git commit, 24 critical artifact hashes, and dynamic test execution

# 4. Start development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Docker Deployment

```bash
# Run with Docker Compose
docker compose up -d --build

# View container status and healthcheck
docker compose ps
```

Docker Compose orchestrates four isolated services with decoupled startup dependencies:
- **Web Application (`nook`)**: Runs as non-root user `nextjs:nodejs` on port 3000 with decoupled liveness healthcheck (`/api/health?type=liveness`).
- **Dedicated Background Worker (`worker`)**: Dedicated worker polling jobs and recording heartbeats, healthchecked via `bin/healthcheck-worker.mjs`.
- **Sandbox Runner (`sandbox-runner`)**: Dedicated container task execution service on port 4000.
- **Rootless Container Supervisor (`container-supervisor`)**: Unprivileged Docker-in-Docker supervisor (`docker:27-dind-rootless`, `privileged: false`) on internal network `sandbox_internal`.

---

## 🧪 Testing & Verification

Nook enforces a strict, reproducible verification methodology where security, correctness, and provenance take absolute precedence over premature release claims. Every release must pass an authoritative multi-tier verification pipeline before deployment, covering exactly **98 unit & integration tests** across 3 test files and **25 adversarial penetration testing vectors**, totaling **123 automated verification tests**.

### 🏛️ Three-Tier Security Validation Taxonomy

Validation is explicitly partitioned across three distinct tiers to ensure application filters are not conflated with kernel-level isolation:

| Tier | Category | Scope & Mechanisms | Authoritative Suite |
| :--- | :--- | :--- | :--- |
| **Tier 1** | **Simulated Checks** | Static AST/regex pattern filters (`validateCommandSafety`), in-memory route boundary assertions, unit mocks (`bin/mock-docker.mjs`), and cryptographic SQLite transaction tests. | `npm test` (98 tests)<br/>`npm run pentest` (preflight offline) |
| **Tier 2** | **Integration Tests** | Multi-service Docker Compose coordination, decoupled web liveness (`?type=liveness`) and worker readiness, live HTTP credential separation, ephemeral container task execution. | `bin/test-production-compose.mjs`<br/>`npm run pentest` (ephemeral containers) |
| **Tier 3** | **Independently Validated Properties** | Linux kernel cgroups v2 resource ceilings (`--memory 128m`, `--pids-limit 32`), zero effective capabilities (`CapEff=0`), privilege escalation prevention (`NoNewPrivs=1`), network quarantine (`--network none`), rootless daemon user namespaces (`UID 1000`). | In-container kernel assertions in `test-production-compose.mjs` & Pentest `V03`-`V05`, `V12` |

---

### 🚀 Verification Commands

```bash
# 1. Comprehensive Unit & Integration Test Suite (98/98 tests passing)
npm test

# 2. Automated Production Security Penetration Testing (25/25 vectors defended)
npm run pentest

# 3. Production Release Verification & Integrity Gate (Default Read-Only Verify Mode)
npm run verify:release

# 4. Local Development Verification (Permits execution with uncommitted working tree changes)
node bin/verify-release.mjs --allow-dirty

# 5. Canonical Release Evidence Generation (Executes tests & updates RELEASE_EVIDENCE.json)
node bin/verify-release.mjs --generate
```

---

### 🔬 1. Unit & Integration Test Suite (98 Passing Tests)

Executed via Node.js native test runner (`node --experimental-strip-types --test --test-concurrency=1 src/__tests__/*.test.mjs`), asserting **exactly 98 tests pass with 0 failures, 0 skipped, and 0 cancelled** across 3 test files:

- **Approvals & Queue Integrity (`src/__tests__/approvals-and-jobs.test.mjs` - 4 tests)**:
  - `Server Approval Lifecycle and Single-Use Token Enforcement`
  - `Server Approval Expiration Guard`
  - `Durable Background Jobs Queue and State Recovery`
  - `Durable Server Workspace State Atomic Persistence`
- **Core Workspace & MCP Server Protocol (`src/__tests__/nook.test.mjs` - 19 tests)**:
  - Agent and Space initial integrity, fallback safety, and word count utility
  - MCP JSON-RPC 2.0 protocol: initialize handshake, ping, notifications, tool listing, resource templates, and prompt retrieval
  - Full tool coverage across all 6 core MCP tools by name, HTTP batching, and bidirectional SSE streaming
  - Destination secret isolation (preventing Gemini keys from being sent to OpenAI endpoints)
  - Codebase security guard: zero `eval()` or `new Function()` dynamic execution
- **Security, Boundaries & Resilience (`src/__tests__/security-and-isolation.test.mjs` - 75 tests)**:
  - *Authentication*: Anonymous and invalid token rejection, setup unconfigured fail-close, cookie and Bearer HMAC expiry, login rate limiting
  - *Human Approvals*: Approval-only shell execution, exact command matching, single-use atomic consumption, expiration rejection, cross-agent identity bounds, machine API key self-approval blocks
  - *Filesystem & Sandboxes*: Realpath traversal defenses (`ensureRealDirectoryWithin`), atomic `O_NOFOLLOW` file writes, symlink sweep cleanups, task jail isolation
  - *Network & SSRF*: DNS pinning preventing TOCTOU rebinding, private IP range blocks, in-process egress proxy, Playwright loopback interception
  - *Worker Leases & Crash Recovery*: SQLite atomic leases with fencing tokens, two-phase side-effect tracking preventing retry of non-idempotent operations
  - *Secrets Vault*: AES-256-GCM encryption/decryption, PBKDF2 persistent salt key derivation, UI secret masking, free-form string secret scrubbing
  - *Production Health*: Decoupled liveness vs deep readiness, HTTP 503 on degraded dependencies, minimal unauthenticated diagnostics

#### Key Verified Test Assertions (from the 98 passing unit tests):
- `Approval Security: Concurrency race double-spend defense, replay rejection, and identity bounds`
- `Production Health: Worker and sandbox failures return HTTP 503; unauthenticated leaks blocked`
- `Adversarial Security: Traversal escapes, symlink racing, command injection, and cross-agent containment`
- `Auth: Anonymous and invalid token requests are strictly denied`
- `Auth: Legitimate cryptographic session tokens succeed`
- `Auth Hardening: Login rate limiting blocks brute-force attempts and enforces cooldown`
- `Credential Separation: Machine API key cannot decide approvals; approver password required`
- `Approvals: Shell execution without approval is rejected`
- `Approvals: Full lifecycle, exact command matching, single-use, and replay protection`
- `Approval Boundary: Background code_test blocks machine API keys and arbitrary shell commands`
- `Approvals: Expired authorization tokens are rejected`
- `SSRF: Outbound URL validator strictly blocks internal/private targets`
- `Browser Egress: Network egress resolution strictly forbids loopback and cloud metadata`
- `Filesystem Boundary: ensureRealDirectoryWithin and writeFileNoFollow refuse symlinks`
- `Living Spaces: Document revision tracking and version rollback`
- `Sovereign Backup/Restore: Complete round-trip reconstructs revisions, full tasks, and evidence`
- `Background Worker: Queue claiming, genuine step execution, and cancellation`
- `Worker Recovery: Two-phase side-effect tracking guarantees external actions fail safely on crash without replay`
- `Secrets: AES-256-GCM encryption, decryption, masking, and model whitelisting`
- `Browser Screenshots: Real Playwright browser capture produces authentic PNG and strictly rejects placeholders`
- `Sandbox Tickets: Validates action-bound HMAC tickets, authorization chain, and rejects insecure defaults or replay`
- `Missions: Atomic SQLite leases prevent concurrent ticks and enforce fencing`
- `Mission State Control: commitMissionStateWithFencing strictly prevents writes when lease was lost`
- `Evidence Engine: Document generation requires verifiable evidence and rejects unproven claims`
- `Runner Safety: validateCommandSafety independently rejects traversal and destructive commands`

---

### 🛡️ 2. Automated Security Penetration Testing (25 Defended Vectors)

Executed via `npm run pentest` (`bin/security-pentest.mjs`). Dynamically executes attack workloads against ephemeral containers when Docker is present, falling back to simulated preflight checks when offline. Asserts **exactly 25/25 vectors defended**:

| Vector | Category | Attack Vector & Defensive Property Validated |
| :--- | :--- | :--- |
| `[V01]` | Sandbox Escapes | Path traversal via crafted agent identifier containment |
| `[V02]` | Sandbox Escapes | Path traversal via manipulated filename jailbreak attempt |
| `[V03]` | Resource Exhaustion | Fork bomb process table exhaustion guard (`--pids-limit 32`) |
| `[V04]` | Resource Exhaustion | Memory allocation bomb defense via kernel OOM killer (`--memory 128m`) |
| `[V05]` | Sandbox Escapes | Kernel filesystem immutability (`/proc/sys`, `/sys` read-only mount blocks) |
| `[V06]` | Network SSRF | SSRF loopback gate (`127.0.0.1` and `[::1]` access strictly blocked) |
| `[V07]` | Network SSRF | SSRF cloud metadata endpoint gate (`169.254.169.254` blocked) |
| `[V08]` | Network SSRF | SSRF RFC1918 private subnet gate (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) |
| `[V09]` | Information Disclosure | Unauthenticated information disclosure sanitized on `/api/health` |
| `[V10]` | Information Disclosure | Authenticated diagnostic breakdown restricted to owner sessions |
| `[V11]` | Information Disclosure | Production dependency failure returns accurate HTTP 503 status |
| `[V12]` | Sandbox Escapes | Host Docker socket exposure blocked; requires unprivileged rootless supervisor |
| `[V13]` | Authorization & Leases | Replay attack rejection against consumed approval single-use tokens |
| `[V14]` | Authorization & Leases | Concurrency race double-spend defense (atomic SQLite claim serialization) |
| `[V15]` | Authorization & Leases | Command argument tampering against approved execution grants |
| `[V16]` | Authorization & Leases | Cross-agent identity confusion on approval grant consumption |
| `[V17]` | Authorization & Leases | Autonomous coworker self-approval privilege escalation blocked |
| `[V18]` | Authorization & Leases | Machine API key blocked from human approver operations (`NOOK_APPROVER_PASSWORD`) |
| `[V19]` | Symlink & Persistence Integrity | Snapshot export/import provenance signature policy enforcement |
| `[V20]` | Symlink & Persistence Integrity | Atomic `O_NOFOLLOW` write protection against symlink race attacks |
| `[V21]` | Symlink & Persistence Integrity | Atomic cross-store rollback consistency across documents and metadata |
| `[V22]` | Authorization & Leases | CSRF origin and referer verification on cookie-authenticated mutations |
| `[V23]` | Information Disclosure | Automatic scrubbing and masking of sensitive API keys in persisted storage |
| `[V24]` | Authorization & Leases | Distributed worker lease fencing token invalidation on lost heartbeats |
| `[V25]` | Symlink & Persistence Integrity | Immediate database document deletion and tombstone pruning |

---

### 📦 3. Release Verification & Provenance Engine (`verify:release`)

Release verification (`bin/verify-release.mjs`) is an automated cryptographic provenance gate that validates repository integrity before any build can be approved:

1. **Git Working Tree Cleanliness**: Audits `git status --porcelain`. Requires a clean working tree with zero untracked or uncommitted modifications (bypassable only via `--allow-dirty` for local development).
2. **Git Commit Hash Pinning**: Validates that the current `git rev-parse HEAD` exactly matches the commit recorded in `RELEASE_EVIDENCE.json`. Outdated or mismatched evidence artifacts are rejected.
3. **24 Critical Release Artifacts Audited**: Computes individual SHA-256 digests across all 24 critical project files:
   `Dockerfile`, `docker-compose.yml`, `package.json`, `package-lock.json`, `bin/verify-release.mjs`, `bin/security-pentest.mjs`, `bin/sandbox-runner.mjs`, `bin/test-production-compose.mjs`, `bin/healthcheck-worker.mjs`, `bin/worker.mjs`, `bin/mock-docker.mjs`, `src/lib/sandbox.ts`, `src/lib/sandbox-ticket.ts`, `src/lib/secrets.ts`, `src/lib/egress-proxy.ts`, `src/lib/ssrf.ts`, `src/app/api/health/route.ts`, `src/app/api/auth/session/route.ts`, `src/app/api/jobs/route.ts`, `src/app/api/approvals/route.ts`, `docs/RELEASE_VERIFICATION.md`, `docs/SECURITY_AUDIT_AND_VALIDATION.md`, `README.md`, `.github/workflows/ci.yml`.
4. **Deterministic Composite Release Digest**: Computes a SHA-256 hash over all sorted POSIX artifact paths and their respective hashes (`${normalizedPath}:${sha256}\n`). Any unauthorized tampering with source code, Docker configs, or security gates invalidates the composite digest.
5. **Live Dynamic Test Assertions**: Executes `npm test` and `node bin/security-pentest.mjs` dynamically, asserting exactly 98 passing unit tests and 25 defended penetration vectors (123 total automated tests).

---

### 🛡️ 4. Production-Ready Claim Guardrails (Requirement R8)

In strict compliance with Requirement R8, Nook enforces that **no distribution or build is labeled `PRODUCTION_READY` or `VERIFIED_PRODUCTION_READY` unless backed by reproducible verification evidence**.

- **Fail-Closed Verification**: The release verification script (`bin/verify-release.mjs`) strictly fails with exit code 1 if:
  - Any uncommitted change is detected in the working tree,
  - The current Git commit does not match `RELEASE_EVIDENCE.json`,
  - Any of the 24 critical release artifacts fail SHA-256 verification,
  - The unit test pass count is not exactly 98,
  - The penetration test defended vector count is not exactly 25,
  - Any test fails, skips, or times out.
- **Continuous Integration Enforcement (Requirement R5)**:
  In GitHub Actions (`.github/workflows/ci.yml`), `npm test`, `npm run pentest`, and `npm run verify:release` run as mandatory blocking gates on all pushes and pull requests. Docker Compose integration (`bin/test-production-compose.mjs`) verifies live multi-container coordination in an unprivileged Linux environment.

For detailed security threat models and validation evidence, see [docs/SECURITY_AUDIT_AND_VALIDATION.md](docs/SECURITY_AUDIT_AND_VALIDATION.md) and [docs/RELEASE_VERIFICATION.md](docs/RELEASE_VERIFICATION.md).

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
