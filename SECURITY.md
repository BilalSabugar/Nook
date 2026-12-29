# Security Policy

Nook is a research prototype and is not supported for production use.

## Supported Versions

We actively provide security patches for the following versions:

| Version | Supported          |
| ------- | ------------------ |
| 1.x.x   | :white_check_mark: |
| < 1.0.0 | :x:                |

## Reporting a Vulnerability

The Nook team takes the security of autonomous agent execution, sandboxing, and user privacy very seriously. Because Nook provides agents with sandboxed computers, browser profiles, and shell capabilities, security safeguards and human-in-the-loop review policies are paramount.

If you believe you have found a security vulnerability in Nook:
1. **Do not** report security vulnerabilities via public GitHub issues.
2. Please report the issue privately by submitting a confidential advisory through the repository's **Security** tab ("Report a vulnerability").
3. Include detailed steps to reproduce the issue, along with any relevant proof-of-concept scripts or logs.

### Response Time
- We acknowledge receipt of vulnerability reports within 48 hours.
- We aim to provide an assessment and resolution plan within 7 business days.
- Public credit will be awarded to researchers once the advisory is coordinated and published.

## Container Isolation & Docker-in-Docker (DinD) Trust Boundary

In the default `docker-compose.yml` production topology:
- **`nook-app` (Web Tier)** and **`nook-worker` (Dedicated Worker Tier)** run as unprivileged `nextjs:nodejs` (UID 1000) without access to `/var/run/docker.sock`.
- **`nook-sandbox-runner`** communicates with **`nook-container-supervisor`** (`docker:27-dind-rootless`) over an internal-only Docker network (`sandbox_internal`) to spawn short-lived, network-isolated (`--network none`), capability-dropped (`--cap-drop ALL`) task containers.
- **Resource limits are not enforced in Compose**: the rootless supervisor runs without cgroups, so `--memory`, `--cpus` and `--pids-limit` on task containers have no effect there. A memory or fork bomb can affect the supervisor and the host.
- **Supervisor boundary**: `docker-compose.yml` runs the supervisor as `docker:27-dind-rootless` with `privileged: false`, but with `seccomp=unconfined`, an unconfined AppArmor profile and `systempaths=unconfined`, and its Docker API on port 2375 has no authentication (it is reachable only on the internal network). This has not been independently reviewed. For untrusted or multi-tenant use, place it inside a dedicated VM or use a sandboxed runtime such as gVisor or Kata Containers.
- **Network Binding**: By default, `docker-compose.yml` binds the web port to `127.0.0.1:3000:3000` (`${NOOK_BIND_ADDRESS:-127.0.0.1}:3000:3000`). Place a TLS-terminating reverse proxy in front of Nook before exposing it to external networks, and run `npm run doctor` prior to launch to verify secret entropy and configuration posture.
