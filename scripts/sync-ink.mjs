// Adapted from opengxp-initiative/jig scripts/sync-ink.mjs at 3222df40da215e026368a8dcc4deb900a3a90f03 (Apache-2.0).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const source = 'https://github.com/opengxp-initiative/ink';
const vendor = fileURLToPath(new URL('../vendor/ink', import.meta.url));
const packagePaths = ['ts/packages/kit', 'ts/packages/format'];
const requiredFiles = ['LICENSE', ...packagePaths.map(path => `${path}/package.json`)];
const upstreamPaths = [...requiredFiles, 'NOTICE', ...packagePaths.map(path => `${path}/src`)];
const sha = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const managedPath =
  /^(?:LICENSE|NOTICE|ts\/packages\/(?:kit|format)\/(?:package\.json|src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.ts))$/;

try {
  const { values } = parseArgs({
    options: { check: { type: 'boolean' }, from: { type: 'string' }, commit: { type: 'string' } },
  });
  if (values.check && !values.from && !values.commit) {
    const pin = checkSnapshot(vendor);
    console.log(`Ink TypeScript snapshot matches ${pin.commit} (${Object.keys(pin.files).length} files)`);
  } else if (!values.check && values.from && values.commit && sha.test(values.commit)) {
    const snapshot = readUpstream(resolve(values.from), values.commit);
    installSnapshot(snapshot, values.commit);
    console.log(`Synchronized Ink TypeScript from ${values.commit}`);
  } else {
    throw new Error('Use --check or --from <Ink Git checkout> --commit <full commit SHA>.');
  }
} catch (error) {
  console.error(`Ink snapshot: ${error.message}`);
  process.exitCode = 1;
}

function checkSnapshot(root, allowBootstrap = false) {
  if (!lstatSync(root).isDirectory()) throw new Error('Snapshot root must be a directory');
  const pinFile = join(root, 'pin.json');
  if (!lstatSync(pinFile).isFile()) throw new Error('pin.json must be a regular file');
  const pin = JSON.parse(readFileSync(pinFile, 'utf8'));
  if (
    pin.source !== source ||
    (!(typeof pin.commit === 'string' && sha.test(pin.commit)) && !(allowBootstrap && pin.commit === null)) ||
    !pin.files ||
    typeof pin.files !== 'object' ||
    Array.isArray(pin.files)
  ) {
    throw new Error('Invalid Ink source pin');
  }
  assertRequiredFiles(new Set(Object.keys(pin.files)));
  const paths = snapshotPaths(root);
  for (const [file, digest] of Object.entries(pin.files)) {
    if (!managedPath.test(file) || !sha256.test(digest) || !paths.delete(file))
      throw new Error(`Invalid or missing pinned file ${file}`);
    if (hash(readFileSync(join(root, file))) !== digest) throw new Error(`SHA-256 mismatch for ${file}`);
  }
  if (paths.size) throw new Error(`Unpinned files: ${[...paths].join(', ')}`);
  return pin;
}

function readUpstream(checkout, commit) {
  const git = (...args) =>
    execFileSync('git', ['--no-replace-objects', '-C', checkout, ...args], {
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
      maxBuffer: 8 * 1024 * 1024,
    });
  const revision = git('rev-parse', '--verify', `${commit}^{commit}`).toString().trim();
  if (revision !== commit) throw new Error('The pin must identify a commit object directly');
  const entries = git('ls-tree', '-r', '-z', commit, '--', ...upstreamPaths)
    .toString()
    .split('\0')
    .filter(Boolean);
  const files = new Map();
  for (const entry of entries) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
    if (!match || !managedPath.test(match[2])) throw new Error(`Unexpected upstream snapshot entry ${entry}`);
    files.set(match[2], git('cat-file', 'blob', match[1]));
  }
  assertRequiredFiles(files);
  return files;
}

function installSnapshot(snapshot, commit) {
  const parent = dirname(vendor);
  mkdirSync(parent, { recursive: true });
  const temporary = mkdtempSync(join(parent, '.ink-sync-'));
  const next = join(temporary, 'next');
  const previous = join(temporary, 'previous');
  try {
    mkdirSync(next);
    for (const [file, bytes] of snapshot) {
      const path = join(next, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
    const files = Object.fromEntries([...snapshot.keys()].sort().map(file => [file, hash(snapshot.get(file))]));
    writeFileSync(join(next, 'pin.json'), JSON.stringify({ source, commit, files }, null, 2) + '\n');
    if (existsSync(vendor)) {
      checkSnapshot(vendor, true);
      const readme = join(vendor, 'README.md');
      if (existsSync(readme)) writeFileSync(join(next, 'README.md'), readFileSync(readme));
    }
    checkSnapshot(next);

    if (existsSync(vendor)) renameSync(vendor, previous);
    try {
      renameSync(next, vendor);
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, vendor);
      throw error;
    }
  } finally {
    if (existsSync(vendor) || !existsSync(previous)) rmSync(temporary, { recursive: true, force: true });
  }
}

function snapshotPaths(root) {
  const files = new Set();

  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const file = relative(root, path).split(sep).join('/');
      if (entry.isFile() && (file === 'README.md' || file === 'pin.json')) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.add(file);
      else throw new Error(`Snapshot path is not a regular file: ${file}`);
    }
  }

  walk(root);
  return files;
}

function assertRequiredFiles(files) {
  for (const file of requiredFiles) {
    if (!files.has(file)) throw new Error(`Required source file is missing: ${file}`);
  }
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
