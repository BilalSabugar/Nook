#!/usr/bin/env node

/**
 * Nook Release Verification & Provenance Evidence Engine
 *
 * Requirements Addressed:
 * - R2: Dynamic child process execution of unit tests (98) and penetration tests (25)
 * - R3: Git commit validation, clean working tree enforcement, artifact cryptographic hashes
 * - R8: Production-ready claim guardrails and fail-closed security semantics
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execSync } from 'child_process';

const ROOT_DIR = process.cwd();
const EVIDENCE_FILE = path.join(ROOT_DIR, 'RELEASE_EVIDENCE.json');

/**
 * Canonical list of critical release artifacts audited by release verification.
 */
export const CRITICAL_ARTIFACTS = [
  'Dockerfile',
  'docker-compose.yml',
  'package.json',
  'package-lock.json',
  'bin/verify-release.mjs',
  'bin/security-pentest.mjs',
  'bin/sandbox-runner.mjs',
  'bin/test-production-compose.mjs',
  'bin/healthcheck-worker.mjs',
  'bin/worker.mjs',
  'bin/mock-docker.mjs',
  'src/lib/sandbox.ts',
  'src/lib/sandbox-ticket.ts',
  'src/lib/secrets.ts',
  'src/lib/egress-proxy.ts',
  'src/lib/ssrf.ts',
  'src/app/api/health/route.ts',
  'src/app/api/auth/session/route.ts',
  'src/app/api/jobs/route.ts',
  'src/app/api/approvals/route.ts',
  'docs/RELEASE_VERIFICATION.md',
  'docs/SECURITY_AUDIT_AND_VALIDATION.md',
  'README.md',
  '.github/workflows/ci.yml',
];

/**
 * Strips ANSI terminal escape sequences from child process output.
 */
export function stripAnsi(text) {
  return typeof text === 'string'
    ? text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    : '';
}

/**
 * Computes raw SHA-256 hex digest for a file.
 */
export function computeSha256(filePath) {
  const fullPath = path.isAbsolute(filePath) ? filePath : path.join(ROOT_DIR, filePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Critical artifact not found on disk: ${filePath}`);
  }
  const content = fs.readFileSync(fullPath);
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Computes deterministic SHA-256 composite digest over sorted POSIX artifact paths.
 */
export function computeCompositeDigest(artifactManifest) {
  const compositeHasher = crypto.createHash('sha256');
  const sortedPaths = Object.keys(artifactManifest).sort();
  for (const relPath of sortedPaths) {
    const normalizedPath = relPath.replace(/\\/g, '/');
    const sha256 = artifactManifest[relPath].sha256;
    compositeHasher.update(`${normalizedPath}:${sha256}\n`);
  }
  return compositeHasher.digest('hex');
}

/**
 * Executes a shell command synchronously with standard security parameters.
 */
export function executeCommand(command, options = {}) {
  try {
    const stdout = execSync(command, {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: options.timeout || 180000,
      env: {
        ...process.env,
        FORCE_COLOR: '0',
        NO_COLOR: '1',
        ...(options.env || {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return {
      success: true,
      exitCode: 0,
      stdout: stdout || '',
      stderr: '',
    };
  } catch (err) {
    return {
      success: false,
      exitCode: err.status ?? (err.signal ? 128 + 9 : 1),
      stdout: err.stdout ? err.stdout.toString() : '',
      stderr: err.stderr ? err.stderr.toString() : err.message,
      error: err,
    };
  }
}

/**
 * Retrieves authoritative Git metadata. Fails closed if repository is invalid.
 */
export function getGitMetadata() {
  try {
    const commit = execSync('git rev-parse HEAD', {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();

    if (!/^[0-9a-f]{40,64}$/i.test(commit)) {
      throw new Error(`Invalid Git commit hash: "${commit}"`);
    }

    let branch = 'unknown';
    try {
      branch = execSync('git rev-parse --abbrev-ref HEAD', {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    } catch {
      // In detached HEAD (e.g. CI runner), attempt fallback from environment
    }
    if (branch === 'HEAD' || branch === 'unknown' || !branch) {
      branch = process.env.GITHUB_REF_NAME || process.env.GITHUB_HEAD_REF || 'detached-head';
    }

    const commitTimestamp = execSync('git log -1 --format=%cI', {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();

    let parents = [];
    try {
      const parentsRaw = execSync('git log -1 --format=%P', {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
      if (parentsRaw) {
        parents = parentsRaw.split(/\s+/).filter(Boolean);
      }
    } catch {
      try {
        const rawCommit = execSync('git cat-file -p HEAD', {
          cwd: ROOT_DIR,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const parentMatches = [...rawCommit.matchAll(/^parent\s+([0-9a-f]{40,64})/gm)];
        parents = parentMatches.map((m) => m[1]);
      } catch {
        // Initial commit or shallow clone
      }
    }

    return { commit, branch, commitTimestamp, parents };
  } catch (err) {
    throw new Error(`Git repository inspection failed: ${err.message}. Release verification requires a valid Git repository.`);
  }
}

/**
 * Inspects Git working tree status via `git status --porcelain`.
 */
export function checkGitWorkingTree(options = {}) {
  const allowDirty = Boolean(options.allowDirty);
  const allowEvidenceFile = Boolean(options.allowEvidenceFile);

  // Active detection of index suppression tampering (assume-unchanged / skip-worktree)
  try {
    const lsOut = execSync('git ls-files -v', {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 10 * 1024 * 1024,
    }).trim();

    const tamperedLine = lsOut.split(/\r?\n/).map((l) => l.trim()).find((l) => /^[a-z]\s/.test(l));
    if (tamperedLine) {
      throw new Error(`Index tampering detected: one or more tracked files have assume-unchanged or skip-worktree flags set (${tamperedLine}). Release verification requires an unmasked, clean Git index.`);
    }
  } catch (err) {
    if (err.message.includes('Index tampering detected')) {
      throw err;
    }
  }

  try {
    const statusOut = execSync('git status --porcelain', {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 10 * 1024 * 1024,
    }).trim();

    if (!statusOut) {
      return { clean: true, dirtyFiles: [], bypassed: false };
    }

    const lines = statusOut.split(/\r?\n/).filter(Boolean);
    const dirtyFiles = [];

    for (const rawLine of lines) {
      const match = rawLine.match(/^([ MADRCU?!]{1,2})\s+(.+)$/);
      const filePath = match ? match[2].trim() : rawLine.replace(/^[ MADRCU?!]+\s+/, '').trim();
      const normalizedPath = filePath.replace(/\\/g, '/');
      if (allowEvidenceFile && (normalizedPath === 'RELEASE_EVIDENCE.json' || normalizedPath.endsWith('/RELEASE_EVIDENCE.json'))) {
        continue;
      }
      dirtyFiles.push(rawLine.trim());
    }

    if (dirtyFiles.length > 0) {
      if (allowDirty) {
        return { clean: false, dirtyFiles, bypassed: true };
      }
      return { clean: false, dirtyFiles, bypassed: false };
    }

    return { clean: true, dirtyFiles: [], bypassed: false };
  } catch (err) {
    throw new Error(`Failed to execute 'git status --porcelain': ${err.message}`);
  }
}

/**
 * Audits all critical release artifacts on disk and computes composite digest.
 */
export function auditCriticalArtifacts() {
  const artifactManifest = {};
  for (const rawPath of CRITICAL_ARTIFACTS) {
    const normalizedPath = rawPath.replace(/\\/g, '/');
    const fullPath = path.join(ROOT_DIR, normalizedPath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing critical release artifact: ${normalizedPath}`);
    }
    const hash = computeSha256(fullPath);
    const stat = fs.statSync(fullPath);
    artifactManifest[normalizedPath] = {
      sha256: hash,
      sizeBytes: stat.size,
    };
  }

  const compositeDigest = computeCompositeDigest(artifactManifest);
  return { artifactManifest, compositeDigest };
}

/**
 * Dynamically executes `npm test` and `node bin/security-pentest.mjs`,
 * asserts exit code 0 and exact test / vector counts.
 */
export function runTestSuites() {
  console.log('[Test Execution] Running unit test suite (`npm test`)...');
  const unitResult = executeCommand('npm test', { timeout: 180000 });
  const cleanUnitStdout = stripAnsi(unitResult.stdout);

  if (!unitResult.success || unitResult.exitCode !== 0) {
    console.error('✖ Unit test execution failed with exit code:', unitResult.exitCode);
    if (unitResult.stderr) console.error(unitResult.stderr);
    throw new Error(`Unit test execution failed (exit code ${unitResult.exitCode})`);
  }

  const testsMatch = cleanUnitStdout.match(/^ℹ\s+tests\s+(\d+)/m);
  const passMatch = cleanUnitStdout.match(/^ℹ\s+pass\s+(\d+)/m);
  const failMatch = cleanUnitStdout.match(/^ℹ\s+fail\s+(\d+)/m);
  const cancelledMatch = cleanUnitStdout.match(/^ℹ\s+cancelled\s+(\d+)/m);
  const skippedMatch = cleanUnitStdout.match(/^ℹ\s+skipped\s+(\d+)/m);
  const todoMatch = cleanUnitStdout.match(/^ℹ\s+todo\s+(\d+)/m);

  if (!testsMatch || !passMatch || !failMatch) {
    throw new Error('Unit test runner output format unparseable: summary metrics missing.');
  }

  const unitTotal = parseInt(testsMatch[1], 10);
  const unitPass = parseInt(passMatch[1], 10);
  const unitFail = parseInt(failMatch[1], 10);
  const unitCancelled = cancelledMatch ? parseInt(cancelledMatch[1], 10) : 0;
  const unitSkipped = skippedMatch ? parseInt(skippedMatch[1], 10) : 0;
  const unitTodo = todoMatch ? parseInt(todoMatch[1], 10) : 0;

  if (unitTotal !== 98 || unitPass !== 98) {
    throw new Error(`Unit test assertion failed: expected exactly 98 passing tests, got ${unitPass}/${unitTotal}`);
  }
  if (unitFail !== 0) {
    throw new Error(`Unit test assertion failed: ${unitFail} test(s) failed`);
  }
  if (unitCancelled !== 0 || unitSkipped !== 0 || unitTodo !== 0) {
    throw new Error(`Unit test assertion failed: unverified tests detected (cancelled: ${unitCancelled}, skipped: ${unitSkipped}, todo: ${unitTodo})`);
  }

  console.log(`  ✔ Unit Tests Verified: ${unitPass}/${unitTotal} passing (0 failed, 0 skipped)\n`);

  console.log('[Test Execution] Running security penetration test suite (`node bin/security-pentest.mjs`)...');
  const pentestResult = executeCommand('node bin/security-pentest.mjs', { timeout: 180000 });
  const cleanPentestStdout = stripAnsi(pentestResult.stdout);

  if (!pentestResult.success || pentestResult.exitCode !== 0) {
    console.error('✖ Penetration test suite failed with exit code:', pentestResult.exitCode);
    if (pentestResult.stderr) console.error(pentestResult.stderr);
    throw new Error(`Penetration test suite failed (exit code ${pentestResult.exitCode})`);
  }

  const summaryMatch = cleanPentestStdout.match(
    /Penetration Testing Results:\s*(\d+)\/(\d+)\s*vectors defended successfully\s*\((\d+)\s*failed\)/
  );

  if (!summaryMatch) {
    throw new Error('Penetration test runner output unparseable: summary line missing.');
  }

  const pentestPassed = parseInt(summaryMatch[1], 10);
  const pentestTotal = parseInt(summaryMatch[2], 10);
  const pentestFailed = parseInt(summaryMatch[3], 10);
  const vectorMatches = cleanPentestStdout.match(/✔\s*\[PASS\]\s*\[V\d+\]/g) || [];

  if (pentestTotal !== 25 || pentestPassed !== 25) {
    throw new Error(`Penetration test assertion failed: expected exactly 25 defended vectors, got ${pentestPassed}/${pentestTotal}`);
  }
  if (pentestFailed !== 0) {
    throw new Error(`Penetration test assertion failed: ${pentestFailed} attack vector(s) breached boundaries`);
  }
  if (vectorMatches.length !== 25) {
    throw new Error(`Penetration test assertion failed: individual vector passes count mismatch (${vectorMatches.length}/25)`);
  }

  console.log(`  ✔ Penetration Tests Verified: ${pentestPassed}/${pentestTotal} vectors defended (0 failed)\n`);

  return {
    unitTests: {
      total: unitTotal,
      pass: unitPass,
      fail: unitFail,
      cancelled: unitCancelled,
      skipped: unitSkipped,
      todo: unitTodo,
    },
    penetrationTesting: {
      total: pentestTotal,
      passed: pentestPassed,
      failed: pentestFailed,
      vectorCount: vectorMatches.length,
    },
  };
}

/**
 * Validates the schema of a RELEASE_EVIDENCE.json document.
 */
export function validateEvidenceSchema(data) {
  const errors = [];
  if (!data || typeof data !== 'object') {
    return { valid: false, errors: ['Evidence artifact must be a valid JSON object.'] };
  }

  if (typeof data.schemaVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.schemaVersion)) {
    errors.push(`Invalid or missing schemaVersion: expected semver string, got ${data.schemaVersion}`);
  }

  const meta = data.releaseMetadata;
  if (!meta || typeof meta !== 'object') {
    errors.push('Missing releaseMetadata object.');
  } else {
    if (!meta.name || typeof meta.name !== 'string') errors.push('Missing releaseMetadata.name');
    if (!meta.version || typeof meta.version !== 'string') errors.push('Missing releaseMetadata.version');
    if (!meta.generatedAt || isNaN(Date.parse(meta.generatedAt))) errors.push('Invalid releaseMetadata.generatedAt ISO date');
    if (!meta.compositeDigest || !/^[0-9a-f]{64}$/i.test(meta.compositeDigest)) {
      errors.push(`Invalid releaseMetadata.compositeDigest: must be 64-character hex, got ${meta.compositeDigest}`);
    }
    if (!meta.git || typeof meta.git !== 'object') {
      errors.push('Missing releaseMetadata.git object.');
    } else {
      if (!/^[0-9a-f]{40,64}$/i.test(meta.git.commit)) {
        errors.push(`Invalid releaseMetadata.git.commit: must be 40-character hex commit, got ${meta.git.commit}`);
      }
    }
  }

  const summary = data.verificationSummary;
  if (!summary || typeof summary !== 'object') {
    errors.push('Missing verificationSummary object.');
  } else {
    if (typeof summary.status !== 'string') errors.push('Missing verificationSummary.status');
    if (typeof summary.penetrationTestingPassed !== 'number' || summary.penetrationTestingPassed < 25) {
      errors.push(`Invalid verificationSummary.penetrationTestingPassed: expected >= 25, got ${summary.penetrationTestingPassed}`);
    }
    if (summary.penetrationTestingFailed !== undefined && summary.penetrationTestingFailed !== 0) {
      errors.push(`penetrationTestingFailed must be 0, got ${summary.penetrationTestingFailed}`);
    }
    if (summary.unitTestsPassed !== undefined && summary.unitTestsPassed !== 98) {
      errors.push(`unitTestsPassed must be 98, got ${summary.unitTestsPassed}`);
    }
    if (summary.unitTestsFailed !== undefined && summary.unitTestsFailed !== 0) {
      errors.push(`unitTestsFailed must be 0, got ${summary.unitTestsFailed}`);
    }
  }

  const artifacts = data.artifacts;
  if (!artifacts || typeof artifacts !== 'object' || Object.keys(artifacts).length === 0) {
    errors.push('Missing or empty artifacts dictionary.');
  } else {
    for (const [key, item] of Object.entries(artifacts)) {
      if (!item || typeof item !== 'object') {
        errors.push(`Invalid artifact entry for ${key}`);
        continue;
      }
      if (!/^[0-9a-f]{64}$/i.test(item.sha256)) {
        errors.push(`Invalid SHA-256 digest for ${key}: got ${item.sha256}`);
      }
      if (typeof item.sizeBytes !== 'number' || item.sizeBytes <= 0) {
        errors.push(`Invalid sizeBytes for ${key}: got ${item.sizeBytes}`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Runs release verification in Default Read-Only Mode.
 */
export async function runVerifyMode(options = {}) {
  console.log('====================================================================');
  console.log('Nook Production Release Verification & Integrity Gate (Verify Mode)');
  console.log('====================================================================\n');

  // Step 1: Git working tree cleanliness check
  console.log('[Step 1/5] Checking Git working tree cleanliness...');
  const treeStatus = checkGitWorkingTree({
    allowDirty: options.allowDirty,
    allowEvidenceFile: false,
  });

  if (!treeStatus.clean) {
    if (!options.allowDirty) {
      console.error('✖ Git working tree is dirty. Clean Git working tree required for release verification.');
      console.error('  Detected uncommitted, staged, or untracked modifications:');
      treeStatus.dirtyFiles.forEach((f) => console.error(`    ${f}`));
      console.error('\n  Commit changes or specify --allow-dirty for testing.');
      throw new Error('Git working tree is dirty');
    } else {
      console.warn('⚠ Warning: Git working tree is dirty, but continuing because --allow-dirty was specified.');
      treeStatus.dirtyFiles.forEach((f) => console.warn(`    ${f}`));
    }
  } else {
    console.log('  ✔ Git working tree is clean.');
  }

  // Step 2: Authoritative Git metadata
  console.log('\n[Step 2/5] Inspecting Git repository metadata...');
  const gitMeta = getGitMetadata();
  console.log(`  ✔ Current Git Commit: ${gitMeta.commit}`);
  console.log(`  ✔ Current Git Branch: ${gitMeta.branch}`);
  console.log(`  ✔ Commit Timestamp:   ${gitMeta.commitTimestamp}`);

  // Step 3: RELEASE_EVIDENCE.json validation
  console.log('\n[Step 3/5] Validating RELEASE_EVIDENCE.json and cryptographic digests...');
  if (!fs.existsSync(EVIDENCE_FILE)) {
    throw new Error(`Release evidence file not found: ${path.relative(ROOT_DIR, EVIDENCE_FILE)}. Run with --generate to create release evidence.`);
  }

  let evidence;
  try {
    evidence = JSON.parse(fs.readFileSync(EVIDENCE_FILE, 'utf8'));
  } catch (err) {
    throw new Error(`Corrupted RELEASE_EVIDENCE.json: ${err.message}`);
  }

  const schemaCheck = validateEvidenceSchema(evidence);
  if (!schemaCheck.valid) {
    console.error('✖ Schema validation failed for RELEASE_EVIDENCE.json:');
    schemaCheck.errors.forEach((err) => console.error(`    - ${err}`));
    throw new Error('RELEASE_EVIDENCE.json does not conform to required schema');
  }
  console.log('  ✔ Schema validation passed.');

  // Assert commit match
  const recordedCommit = evidence?.releaseMetadata?.git?.commit;
  if (!recordedCommit) {
    throw new Error('Release evidence does not specify a Git commit hash.');
  }

  const isDirectMatch = recordedCommit.trim().toLowerCase() === gitMeta.commit.toLowerCase();
  const isParentMatch = gitMeta.parents.some((p) => p.toLowerCase() === recordedCommit.trim().toLowerCase());

  if (isDirectMatch) {
    console.log(`  ✔ Git commit matches release evidence: ${gitMeta.commit}`);
  } else if (isParentMatch) {
    const diffOutput = execSync(`git diff --name-only ${recordedCommit} ${gitMeta.commit}`, {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    }).trim();
    const changedFiles = diffOutput.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (changedFiles.length !== 1 || changedFiles[0] !== 'RELEASE_EVIDENCE.json') {
      throw new Error(`Release sealing commit (${gitMeta.commit}) modified files other than RELEASE_EVIDENCE.json: ${changedFiles.join(', ')}. Code modifications must be sealed in commit ${recordedCommit}.`);
    }
    console.log(`  ✔ Git commit matches release evidence via parent sealing commit: ${recordedCommit} (Sealing commit HEAD: ${gitMeta.commit})`);
  } else {
    throw new Error(`Git commit mismatch: evidence is for commit ${recordedCommit}, but HEAD is ${gitMeta.commit} and its parents are [${gitMeta.parents.join(', ')}]. Outdated release evidence rejected.`);
  }

  // Audit artifacts on disk and compare with evidence
  const { artifactManifest: liveManifest, compositeDigest: liveComposite } = auditCriticalArtifacts();
  const recordedArtifacts = evidence.artifacts || {};

  for (const relPath of Object.keys(liveManifest)) {
    const recorded = recordedArtifacts[relPath];
    if (!recorded) {
      throw new Error(`Artifact '${relPath}' missing from RELEASE_EVIDENCE.json manifest`);
    }
    const liveItem = liveManifest[relPath];
    if (recorded.sha256 !== liveItem.sha256) {
      throw new Error(`Artifact hash mismatch for ${relPath}: expected ${recorded.sha256}, got ${liveItem.sha256}`);
    }
    if (recorded.sizeBytes !== liveItem.sizeBytes) {
      throw new Error(`Artifact size mismatch for ${relPath}: expected ${recorded.sizeBytes} B, got ${liveItem.sizeBytes} B`);
    }
    console.log(`  ✔ [MATCH] ${relPath} (${liveItem.sha256.slice(0, 12)}...)`);
  }

  if (liveComposite !== evidence?.releaseMetadata?.compositeDigest) {
    throw new Error(`Composite digest mismatch: live composite digest (${liveComposite}) does not match recorded evidence (${evidence?.releaseMetadata?.compositeDigest})`);
  }
  console.log(`  ✔ Composite release checksum matches: ${liveComposite}`);

  // Step 4: Dynamic Test Execution
  console.log('\n[Step 4/5] Executing dynamic test suites for live verification...');
  const testResults = runTestSuites();

  // Step 5: Requirement R8 Production Guardrails
  console.log('[Step 5/5] Evaluating Requirement R8 Production Guardrails...');
  if (evidence.verificationSummary?.status !== 'VERIFIED_PRODUCTION_READY') {
    throw new Error(`Production claim guardrail violation: evidence status is '${evidence.verificationSummary?.status}', expected 'VERIFIED_PRODUCTION_READY'`);
  }
  if (evidence.verificationSummary?.penetrationTestingPassed !== 25) {
    throw new Error(`Production claim guardrail violation: evidence records ${evidence.verificationSummary?.penetrationTestingPassed} pentest passes (expected 25)`);
  }
  if (testResults.penetrationTesting.passed !== evidence.verificationSummary?.penetrationTestingPassed) {
    throw new Error(`Dynamic pentest passes (${testResults.penetrationTesting.passed}) do not match evidence summary (${evidence.verificationSummary?.penetrationTestingPassed})`);
  }
  if (evidence.verificationSummary?.unitTestsPassed !== undefined && evidence.verificationSummary?.unitTestsPassed !== 98) {
    throw new Error(`Production claim guardrail violation: evidence records ${evidence.verificationSummary?.unitTestsPassed} unit test passes (expected 98)`);
  }
  if (evidence.verificationSummary?.unitTestsPassed !== undefined && testResults.unitTests.pass !== evidence.verificationSummary?.unitTestsPassed) {
    throw new Error(`Dynamic unit test passes (${testResults.unitTests.pass}) do not match evidence summary (${evidence.verificationSummary?.unitTestsPassed})`);
  }

  console.log('====================================================================');
  console.log(`✔ Release verification PASSED: Commit ${gitMeta.commit.slice(0, 10)} matches cryptographic evidence and passed all 98 unit tests and 25 penetration vectors.`);
  console.log('  STATUS: VERIFIED_PRODUCTION_READY');
  console.log('====================================================================\n');
}

/**
 * Runs release evidence generation in Generation Mode (`--generate`).
 */
export async function runGenerateMode(options = {}) {
  console.log('====================================================================');
  console.log('Nook Production Release Evidence Generator (--generate Mode)');
  console.log('====================================================================\n');

  // Step 1: Git working tree cleanliness check
  console.log('[Step 1/5] Checking Git working tree cleanliness...');
  const treeStatus = checkGitWorkingTree({
    allowDirty: options.allowDirty,
    allowEvidenceFile: true,
  });

  if (!treeStatus.clean) {
    if (!options.allowDirty) {
      console.error('✖ Git working tree is dirty. Clean Git working tree required for release evidence generation.');
      console.error('  Detected uncommitted, staged, or untracked modifications:');
      treeStatus.dirtyFiles.forEach((f) => console.error(`    ${f}`));
      console.error('\n  Commit changes or specify --allow-dirty for testing.');
      throw new Error('Git working tree is dirty');
    } else {
      console.warn('⚠ Warning: Git working tree is dirty, but generating evidence because --allow-dirty was specified.');
      treeStatus.dirtyFiles.forEach((f) => console.warn(`    ${f}`));
    }
  } else {
    console.log('  ✔ Git working tree is clean.');
  }

  // Step 2: Authoritative Git metadata
  console.log('\n[Step 2/5] Inspecting Git repository metadata...');
  const gitMeta = getGitMetadata();
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));

  console.log(`  ✔ Package: ${pkg.name}@${pkg.version}`);
  console.log(`  ✔ Git Commit: ${gitMeta.commit}`);
  console.log(`  ✔ Git Branch: ${gitMeta.branch}`);
  console.log(`  ✔ Node Runtime: ${process.version} (${process.platform}-${process.arch})`);

  // Step 3: Audit critical artifacts & compute hashes
  console.log('\n[Step 3/5] Auditing critical release artifacts & cryptographic digests...');
  const { artifactManifest, compositeDigest } = auditCriticalArtifacts();
  for (const relPath of Object.keys(artifactManifest)) {
    const item = artifactManifest[relPath];
    console.log(`  ✔ [${item.sha256.slice(0, 12)}...] ${relPath} (${item.sizeBytes} bytes)`);
  }
  console.log(`  ✔ Composite Release Digest (SHA-256): ${compositeDigest}\n`);

  // Step 4: Dynamic Test Execution
  console.log('[Step 4/5] Executing dynamic test suites...');
  const testResults = runTestSuites();

  // Step 5: Requirement R8 Production Guardrails & Evidence Writing
  console.log('[Step 5/5] Formulating canonical release evidence artifact...');
  const evidence = {
    schemaVersion: '1.0.0',
    releaseMetadata: {
      name: pkg.name,
      version: pkg.version,
      generatedAt: new Date().toISOString(),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      git: {
        commit: gitMeta.commit,
        branch: gitMeta.branch,
        commitTimestamp: gitMeta.commitTimestamp,
        cleanWorkingTree: treeStatus.clean,
      },
      compositeDigest: compositeDigest,
    },
    verificationSummary: {
      status: 'VERIFIED_PRODUCTION_READY',
      totalArtifactsAudited: Object.keys(artifactManifest).length,
      unitTestsAudited: testResults.unitTests.total,
      unitTestsPassed: testResults.unitTests.pass,
      unitTestsFailed: testResults.unitTests.fail,
      penetrationTestingVectorsAudited: testResults.penetrationTesting.total,
      penetrationTestingPassed: testResults.penetrationTesting.passed,
      penetrationTestingFailed: testResults.penetrationTesting.failed,
      securityPoliciesEnforced: [
        'Rootless Docker Supervisor (dind-rootless)',
        'Container Capability Drop (cap-drop=ALL)',
        'No New Privileges Flag (no-new-privileges:true)',
        'Atomic O_NOFOLLOW Filesystem Writes',
        'HMAC-SHA256 Single-Use Execution Grants',
        'Zero-Leak Unauthenticated Health Probes',
        'Strict Subnet SSRF Isolation Gate',
        'Shared SQLite Transaction Isolation & Fencing Leases',
      ],
    },
    artifacts: artifactManifest,
  };

  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2) + '\n', 'utf8');

  console.log('====================================================================');
  console.log(`✔ RELEASE_EVIDENCE.json successfully generated and written to disk.`);
  console.log(`  Total Artifacts Audited: ${Object.keys(artifactManifest).length}`);
  console.log(`  Unit Tests Passed:       ${testResults.unitTests.pass}/${testResults.unitTests.total}`);
  console.log(`  Pentest Vectors Defended:${testResults.penetrationTesting.passed}/${testResults.penetrationTesting.total}`);
  console.log(`  Composite Digest:        ${compositeDigest}`);
  console.log('====================================================================\n');
}

/**
 * Displays CLI usage information.
 */
export function displayHelp() {
  console.log(`Nook Release Verification & Provenance Evidence Engine

Usage:
  node bin/verify-release.mjs [options]
  npm run verify:release [-- options]

Options:
  --verify            (Default) Validate repository state, artifact digests, and dynamic test execution against RELEASE_EVIDENCE.json.
  --generate, -g      Execute dynamic test suites, compute artifact hashes, and atomically write RELEASE_EVIDENCE.json.
  --allow-dirty       Permit execution with uncommitted, modified, or untracked files (for development workflow).
  --help, -h          Display this help message and exit.
`);
}

/**
 * Main execution entrypoint.
 */
export async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    displayHelp();
    process.exit(0);
  }

  const isGenerateMode = args.includes('--generate') || args.includes('-g');
  const allowDirty = args.includes('--allow-dirty');

  if (isGenerateMode) {
    await runGenerateMode({ allowDirty });
  } else {
    await runVerifyMode({ allowDirty });
  }
}

// Invoke main entrypoint if this file is executed directly
main().catch((err) => {
  console.error('\n✖ Release verification error:', err.message);
  process.exit(1);
});
