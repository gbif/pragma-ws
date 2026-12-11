#!/usr/bin/env node
/**
 * Runs the rule tests from the command line against a running service.
 *
 * Usage: PRAGMA_URL=http://localhost:8080 node src/main/resources/static/test/run.mjs
 * Exits non-zero if any test fails, so a build can depend on it.
 */
import { runAll } from './runner.mjs';
import './sequence-resolver.test.mjs';

// On failure the description is printed too: whoever broke a rule is usually
// not the person who knows why it was there.
const results = await runAll({
  onResult: (r) => console.log(r.ok
    ? `ok   ${r.name}`
    : `FAIL ${r.name}\n     ${r.error}`
      + (r.description ? `\n     why: ${r.description.replace(/(.{76}) /g, '$1\n          ')}` : '')),
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
