/**
 * Runs the rule tests against the live service, from node or from the browser.
 *
 * This is the only file that differs from the seq-taxonomy copy. There the
 * harness evaluates the script in a node:vm sandbox; here every test is a real
 * POST to /api/scripts/execute, so the rules are exercised through the actual
 * GraalJS context the service builds — frozen globals, JSON boundary and all.
 * The test file and the builders are identical in both repos.
 *
 * Paths are resolved from import.meta.url, which is a file URL under node and
 * an http URL in the page, so neither a working directory nor a context path
 * has to be configured.
 */
export { test, assert, runAll, testNames } from './runner.mjs';
export { hit, occurrenceWith } from './builders.mjs';

const BROWSER = typeof window !== 'undefined';

/** Where to POST. In the page, alongside this file; under node, configurable. */
const API = BROWSER
  ? new URL('../api/scripts/execute', import.meta.url).href
  : `${(globalThis.process?.env?.PRAGMA_URL || 'http://localhost:8080').replace(/\/$/, '')}`
    + '/api/scripts/execute';

const asset = (name) => new URL(`../examples/${name}`, import.meta.url);

async function read(url) {
  if (BROWSER) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.text();
  }
  const { readFileSync } = await import('node:fs');
  return readFileSync(url, 'utf8');
}

export const SCRIPT_SOURCE = await read(asset('dna-identification.js'));

// Fixtures are preloaded so that fixture() can stay synchronous, as it is in
// the node:vm harness: the test file calls it inline as a plain argument.
// The set is taken from the manifest, so adding a case needs nothing here.
const cache = new Map();
{
  const manifest = JSON.parse(await read(asset('examples.json')));
  const names = new Set();
  for (const example of manifest) {
    for (const c of example.cases) {
      for (const f of [c.occurrence, c.context, c.hits]) names.add(f);
    }
  }
  for (const name of names) cache.set(name, await read(asset(name)));
}

/**
 * A fixture, deep-copied so a test mutating `occurrence` cannot affect another.
 *
 * The shared test file asks for `fixtures/<name>`, which is where they live in
 * seq-taxonomy; here the same files are served under `examples/dna/`.
 */
export function fixture(name) {
  const key = name.replace(/^fixtures\//, 'dna/');
  const raw = cache.get(key);
  if (!raw) throw new Error(`no fixture ${key}; known: ${[...cache.keys()].join(', ')}`);
  return JSON.parse(raw);
}

/** Run the script against the service and return what it produced. */
export async function runScript(occurrence, context, hits, { timeoutMs = 2000 } = {}) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ script: SCRIPT_SOURCE, occurrence, context, hits, timeoutMs }),
  });
  if (!res.ok) throw new Error(`${API}: HTTP ${res.status}`);
  const data = await res.json();
  if (!data.success) {
    const e = data.error || {};
    throw new Error(`script failed: ${e.type || '?'} ${e.message || ''}`
      + (e.line ? ` (line ${e.line})` : ''));
  }
  return { result: data.result, occurrence: data.occurrence, logs: data.logs };
}
