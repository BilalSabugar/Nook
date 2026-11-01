# Nook Release Verification & Provenance Specification

This document outlines the independent release verification procedures, cryptographic guarantees, and reproducible build evidence for **Nook Production Releases**.

---

## 1. Release Integrity Model

Nook enforces a deterministic, cryptographic release verification chain ensuring that deployed runtime containers and distributions match audited source code.

```
       [Source Repository (git)]
                  │
                  ▼
   [Cryptographic Manifest Checksum]
   (SHA-256 for all critical modules)
                  │
                  ▼
       [Automated Penetration Test]
    (25 adversarial security vectors)
                  │
                  ▼
       [Automated Test Harness]
       (100+ end-to-end assertions)
                  │
                  ▼
       [RELEASE_EVIDENCE.json]
   (Immutable build & provenance record)
```

---

## 2. Release Verification Command

To verify a production release build and produce cryptographic evidence:

```bash
# 1. Clean environment verification
npm run verify:release

# 2. Automated adversarial penetration test
npm run pentest

# 3. Comprehensive test suite
npm test
```

### Artifacts Audited by `verify:release`:
- `package.json` & `package-lock.json`: Dependency pinning and lockfile tree integrity.
- `next.config.ts`: Content Security Policy and headers configuration.
- `Dockerfile` & `docker-compose.yml`: Container isolation, non-root user enforcement, rootless supervisor.
- `bin/sandbox-runner.mjs`: Task isolation, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`.
- `bin/healthcheck-worker.mjs`: Lease heartbeat health check probe.
- `bin/security-pentest.mjs`: Automated penetration test suite (25 vectors).
- `src/lib/auth.ts`: Authentication, CSRF protection, constant-time validation.
- `src/lib/db.ts`: SQLite transaction serialization, distributed lease fencing tokens.
- `src/lib/sandbox.ts`: Command validation, sensitive file and memory pattern blocks.
- `src/lib/ssrf.ts`: Outbound network access control and private subnet gates.
- `src/app/api/health/route.ts`: Operational health probe with zero-leak unauthenticated responses.
- `src/app/api/approvals/route.ts`: Single-use atomic token consumption and HMAC-SHA256 grants.
- `src/app/api/sandbox/exec/route.ts`: Cryptographic execution grant validation and session binding.
- `src/app/api/workspace/state/route.ts`: Atomic `O_NOFOLLOW` file persistence and cross-store rollback.

---

## 3. Provenance Evidence Structure (`RELEASE_EVIDENCE.json`)

The generated `RELEASE_EVIDENCE.json` contains:

```json
{
  "schemaVersion": "1.0.0",
  "releaseMetadata": {
    "name": "nook",
    "version": "1.0.0",
    "generatedAt": "2026-11-01T10:06:10.731Z",
    "nodeVersion": "v24.12.0",
    "platform": "win32",
    "arch": "x64",
    "git": {
      "commit": "...",
      "branch": "master",
      "commitTimestamp": "..."
    },
    "compositeDigest": "1c8aee6b9eacad5d983ea00737dce5c1cc897951d416b7d1d81b75c24eb8d97c"
  },
  "verificationSummary": {
    "status": "VERIFIED_PRODUCTION_READY",
    "totalArtifactsAudited": 16,
    "penetrationTestingVectorsAudited": 25,
    "penetrationTestingPassed": 25,
    "securityPoliciesEnforced": [ ... ]
  },
  "artifacts": { ... }
}
```

---

## 4. Reproducible Build Verification

To verify that local code matches the release composite digest:

```bash
node -e '
  import("./bin/verify-release.mjs");
'
```

Any untracked tampering or unauthorized modification of sandbox boundaries or security controls will alter the `compositeDigest`, failing release validation.

