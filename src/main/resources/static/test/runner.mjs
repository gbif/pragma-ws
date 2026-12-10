/**
 * A test registry and assertion shim small enough to run anywhere.
 *
 * The rule tests are the same file in this repo and in seq-taxonomy, and here
 * they run both from node and inside the browser test page. Neither node:test
 * nor any bundler is involved, so there is nothing to install and the page and
 * the build cannot disagree about what passed.
 */

const tests = [];

/** Register a test. Bodies are async because running one is an HTTP call. */
export function test(name, fn) {
  tests.push({ name, fn });
}

export const testNames = () => tests.map((t) => t.name);

class AssertionError extends Error {
  constructor(message, actual, expected) {
    super(message);
    this.name = 'AssertionError';
    this.actual = actual;
    this.expected = expected;
  }
}

const show = (v) => {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === undefined) return 'undefined';
  try { return JSON.stringify(v); } catch { return String(v); }
};

/**
 * The subset of node:assert/strict the rule tests use, and no more.
 *
 * deepEqual compares by JSON rather than by structure, which is deliberate:
 * values coming back over HTTP, or out of a vm realm, are never
 * reference-equal to this realm's prototypes, and node's deepStrictEqual
 * rejects them for that alone.
 */
export const assert = {
  equal(actual, expected, message) {
    if (actual !== expected && !(Number.isNaN(actual) && Number.isNaN(expected))) {
      throw new AssertionError(
        message || `expected ${show(expected)}, got ${show(actual)}`, actual, expected);
    }
  },
  deepEqual(actual, expected, message) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new AssertionError(message || `expected ${b}, got ${a}`, actual, expected);
  },
  ok(value, message) {
    if (!value) throw new AssertionError(message || `expected a truthy value, got ${show(value)}`);
  },
  match(value, regex, message) {
    if (!regex.test(value)) {
      throw new AssertionError(message || `${show(value)} does not match ${regex}`);
    }
  },
  doesNotMatch(value, regex, message) {
    if (regex.test(value)) {
      throw new AssertionError(message || `${show(value)} unexpectedly matches ${regex}`);
    }
  },
};

/**
 * Run every registered test in order, reporting each as it finishes.
 *
 * Never throws: a thrown assertion is one failed result, so one broken rule
 * does not hide the state of the others.
 */
export async function runAll({ onResult } = {}) {
  const results = [];
  for (const t of tests) {
    const started = Date.now();
    let result;
    try {
      await t.fn();
      result = { name: t.name, ok: true, ms: Date.now() - started };
    } catch (e) {
      result = {
        name: t.name,
        ok: false,
        ms: Date.now() - started,
        error: e && e.message ? e.message : String(e),
        stack: e && e.stack,
      };
    }
    results.push(result);
    if (onResult) onResult(result);
  }
  return results;
}
