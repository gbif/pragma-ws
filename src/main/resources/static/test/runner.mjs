/**
 * A test registry and assertion shim small enough to run anywhere.
 *
 * The rule tests are the same file in this repo and in seq-taxonomy, and here
 * they run both from node and inside the browser test page. Neither node:test
 * nor any bundler is involved, so there is nothing to install and the page and
 * the build cannot disagree about what passed.
 */

const tests = [];

/**
 * Register a test: test(name, description, fn), or test(name, fn) without one.
 *
 * The description explains why the rule exists, for a reader who does not
 * already have the background. The test page shows it under the rule name, so
 * the page reads as documentation of the rules and not only as a pass list.
 *
 * Bodies are async because running one is an HTTP call.
 */
export function test(name, describedOrFn, maybeFn) {
  const fn = typeof describedOrFn === 'function' ? describedOrFn : maybeFn;
  const description = typeof describedOrFn === 'string' ? describedOrFn : '';
  tests.push({ name, description, fn });
}

export const testNames = () => tests.map((t) => t.name);

/** Name and description of every registered test, for rendering before a run. */
export const testCases = () => tests.map(({ name, description }) => ({ name, description }));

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
  notEqual(actual, expected, message) {
    if (actual === expected || (Number.isNaN(actual) && Number.isNaN(expected))) {
      throw new AssertionError(
        message || `expected something other than ${show(expected)}`, actual, expected);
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
  /**
   * As node's: takes a promise or a function returning one, and optionally a
   * RegExp the error's message must match.
   *
   * Here this asserts that the script itself refused something -- a bad
   * context, say. Over HTTP that surfaces as a failed response which runScript
   * turns back into a thrown Error, so the three harnesses agree on what
   * "the script refused" looks like.
   */
  async rejects(promiseOrFn, regex, message) {
    let threw = null;
    try {
      await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn);
    } catch (e) {
      threw = e;
    }
    if (threw === null) {
      throw new AssertionError(message || 'expected it to reject, but it resolved');
    }
    const text = (threw && threw.message) || String(threw);
    if (regex && !regex.test(text)) {
      throw new AssertionError(
        message || `rejected with ${show(text)}, which does not match ${regex}`);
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
      result = { name: t.name, description: t.description, ok: true, ms: Date.now() - started };
    } catch (e) {
      result = {
        name: t.name,
        description: t.description,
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
