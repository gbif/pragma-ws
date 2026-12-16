# pragma-ws

Spring Boot service that runs JavaScript snippets against a GBIF occurrence record.
The snippets run in a sandboxed [GraalJS](https://www.graalvm.org/latest/reference-manual/js/) context.

## Run

Needs JDK 17+ (built and tested with JDK 17). On a stock JDK, GraalJS runs in interpreter mode (no JIT). That is fine for short snippets.

```bash
mvn spring-boot:run
```

* Test UI: http://localhost:8080/
* API: `POST http://localhost:8080/api/scripts/execute`

## API

Request:

```json
{
  "script": "function run(occurrence, context) { return occurrence.countryCode === 'DK'; }",
  "occurrence": { "countryCode": "DK", "decimalLatitude": 55.67 },
  "context": { "user": "tester" },
  "hits": [ { "nucleotideSequenceID": "8c3a…", "hitRank": 1, "identity": 100.0, "species": "Puma concolor" } ],
  "timeoutMs": 1000
}
```

Response:

```json
{
  "success": true,
  "result": true,
  "occurrence": { "countryCode": "DK", "decimalLatitude": 55.67 },
  "logs": "",
  "durationMs": 12
}
```

When the script fails, `success` is `false` and `error` holds `{type, message, line, column}`.
`type` is one of `SYNTAX`, `RUNTIME`, `TIMEOUT`, `RESOURCE_LIMIT` or `INTERNAL`.
Script failures still return HTTP 200. A blank or oversized script returns 400. When all execution slots are busy, the API returns 503.

### Script conventions

* `occurrence` is a global and can be changed. The response's `occurrence` field shows it after the script ran.
* `context` is a global and is deeply frozen (read-only).
* `hits` is a global array and is deeply frozen (read-only). It defaults to `[]`. Each element is one vsearch output row,
  keyed by the column names of [`org.gbif.vsearch.Hit`](https://github.com/gbif/gbif-spark-batch/blob/dev/src/main/java/org/gbif/vsearch/Hit.java)
  (`nucleotideSequenceID`, `hitRank`, `target`, `identity`, `qcov`, …, `ID`, `class`, `species`).
  A query with no hit has a `null` `target`. `identity` and `qcov` are percentages.
* If the script defines `function run(occurrence, context, hits)`, its return value is `result`.
  Otherwise `result` is the value of the script's last expression.
* Async is supported. If `run` is an `async function`, or the result is any Promise or thenable,
  the service waits for it and returns the resolved value. A rejection is reported as a `RUNTIME` error
  with the line where the error was created.
  There is no event loop: `setTimeout`, `fetch` and similar are not available. A promise that waits on one of them never settles
  and is reported as an error. Top-level `await` is not supported; use `async function run` or an async IIFE.
* `console.log` / `console.error` output is returned in `logs`.
* Results must be JSON-serializable. Functions and `undefined` become `null`.

## Sandbox

Each request gets a fresh GraalJS `Context` built from a shared `Engine`, so no state is shared between requests and parsed code is cached.

* No Java interop (`HostAccess.NONE`, no class lookup). No file/network IO, threads, processes, env vars or native access.
* Data crosses the boundary only as JSON strings, so the script never touches a Java object.
* Limits, configurable in `application.yml` under `pragma.script`: wall-clock timeout (default 1 s, max 10 s),
  statement limit (10M), console output cap (64 KB), script length (100k chars) and concurrent executions (8).
* Memory is not capped per script. Rely on the JVM heap, or move to GraalVM's sandbox (Oracle GraalVM, `SandboxPolicy.ISOLATED`) if you need hard memory limits.

## Examples and tests

Scripts live in `src/main/resources/static/examples/`, listed in
`examples/examples.json`. Each entry names a script and one or more **cases**, and each
case names its own `occurrence`, `context` and `hits` — so one script can be shown
against several inputs. The UI builds its dropdowns from that manifest.

This service exists for the DNA classification work, so `dna-identification.js` is the
only script here. The earlier demonstration examples — `validate.js`, `normalize.js`,
`async.js`, `sequence-resolver.js`, `infinite-loop.js`, `sandbox-escape.js` — have been
removed. The runtime behaviour two of them showed is still covered: the timeout and
sandbox-escape tests live in `ScriptControllerTest` with their scripts inline, where
they belong, since they test the runtime contract rather than any example.

A case may also carry a `description`, shown under the toolbar, and a `timeoutMs`. A case
expected to fail declares `"expect": "error"`.

### dna-identification.js

The selection rule that turns an occurrence's sequences and their vsearch hits into one
identification — a port of `pickBestMatch` from `gbif/sequence-classifier-ws`. Its fixtures
are **real GBIF occurrences searched against the real 5.08M-reference index**, filtered the
way the Spark job filters (only hits within 4 identity points of each sequence's best match),
so they are what the Iceberg table actually holds.

| Case | Result |
|---|---|
| Neither gene reaches species | COI 96.8% and 12S 93.1%, both under their floors → both capped, and they agree at genus *Camponotus* |
| Clean match | 100% over the whole query, no rival → species *Clupea harengus* |
| Two species tied on one sequence | *C. harengus* and *C. pallasii* both at 98.5% with two differences each → genus *Clupea* |
| One gene, below its floor | COI 96.8%, nothing contradicting it → genus *Camponotus* |
| Gene with no reference coverage | H3, which the index does not cover → `null` with reason `NO_MATCHES` |

A call can land above species for three different reasons, and the diagnostics keep them
apart: `cappedFrom` (the reference is too far from the query for the rank it carries),
`tiedReferenceCount` (several references are indistinguishable from each other) and
`demotedTo` (two genes genuinely contradicted each other).

#### The context, and why `datasets.yaml` here is an example

The context has two halves with different owners, so it is built rather than edited:

```
context/constants.yaml  +  context/datasets.yaml  ->  examples/dna/context.json
      (authored)              (a copy -- see below)        (generated)
```

```bash
python3 context/build_context.py            # regenerate
python3 context/build_context.py --check    # write nothing; fail if out of date
```

`constants.yaml` is the authored half: tie windows, identity floors per gene, gene
priority per kingdom, `rankOrder`, `selectorVersion`. Every number in it is a decision
someone has to defend, which is why it is a file people edit and `context.json` is not.

**`context/datasets.yaml` is a copy, and it is an example.** The authoritative file is
`datasets.yaml` in [gbif/sequence-annotation-db-build](https://github.com/gbif/sequence-annotation-db-build),
which is what actually builds the reference index; the copy here exists only to generate
the `referenceDatasets` half, and it describes **one build** of that index.

**It has to follow whatever UDB is deployed.** A hit carries a `dataset` field —
`midori2_12s`, `boldistilled_coi` — written into the reference FASTA header by that
source's converter. The script does not interpret it: it looks the value up in
`referenceDatasets` to enrich the identification with that source's version, taxonomic
scope and citation. That lookup is the whole of attribution, and it is a string join
against a file that is maintained somewhere else.

So the failure is quiet. A `dataset` with no entry does not error — the `basedOn` entry
degrades to `{ "dataset": "<raw name>", "hit": { … } }` with no citation, no version and
no scope. The hit is never what goes missing, so the identification still shows its
evidence and loses only the ability to say where that evidence came from. A
copy describing a different build than the one the batch job searched against therefore
does not break: it publishes identifications that cannot be traced to a source. Add a
source upstream and this copy needs its entry; bump a source's version and this copy must
carry the new one, or every identification it supports is attributed to the wrong version
of it.

`ContextAttributionTest` is what notices: every `dataset` named by a shipped hits fixture
must resolve to an entry carrying a version, target gene and citation. It does not
re-derive the context — that is `build_context.py --check`, which needs Python — so the
guarantee holds in `mvn test` alone.

One detail worth knowing before touching the map: it is keyed on `dataset_name`, the
*output* name the converter writes into headers, not on `short_name`, which names the
source directory. The two differ for 7 of the 26 sources — and all three sources the
fixtures name (`midori2_12s`, `mitofish_12s`, `boldistilled_coi`) are among those 7, so
keying on `short_name` would lose attribution for every example that ships. `short_name`
is carried as a field instead.

Where `datasets.yaml` should ultimately live, and how a deployed UDB is pinned to the
config revision that built it, is open:
[gbif/sequence-annotation-db-build#4](https://github.com/gbif/sequence-annotation-db-build/issues/4).
Until that is settled the copy is kept in step by hand, and its header records the
revision it came from.

Run an example against a running server:

```bash
scripts/run-example.sh --list                           # every script and case
scripts/run-example.sh validate.js
scripts/run-example.sh dna-identification.js 3          # a case by index
scripts/run-example.sh dna-identification.js tie        # or by label substring
scripts/run-example.sh path/to/my-script.js '' http://localhost:8080
```

### Before anything: the JDK

**This build needs a JDK between 17 and 21.** GraalJS 23.1.x calls
`sun.misc.Unsafe.ensureClassInitialized`, which JDK 22 removed, so on a newer JVM the
script executor cannot be constructed and every test fails at once.

Maven does not necessarily use the JDK your shell reports -- Homebrew's Maven ships its
own, so `java -version` can say 17 while `mvn -v` says 27. Check `mvn -v`, and if it names
22 or newer:

```bash
export JAVA_HOME=$(/usr/libexec/java_home -v 17)   # macOS
```

The build enforces this and stops in a couple of seconds with that message, rather than
letting it surface as a Spring context failure.

`mvn test` runs five suites over the REST API:

| Suite | Covers |
|---|---|
| `ScriptControllerTest` | the runtime contract — timeouts, the sandbox, promises, frozen globals — on inline fixtures, so it does not depend on which examples ship |
| `ExamplesManifestTest` | every case in the manifest runs as it says it will, and no script in the directory is missing from the manifest |
| `DnaIdentificationExampleTest` | each shipped case still reaches the answer its label claims, on real data |
| `ContextAttributionTest` | every reference source the hits name can be attributed — i.e. `context/datasets.yaml` has not fallen behind the deployed UDB |
| `JavaScriptRuleTest` | boots the service and runs the JavaScript rule suite against it (see below) |

### The rule tests

`static/test/sequence-resolver.test.mjs` holds the selection rules, one per test on the
smallest data that shows it: gene priority, the tie window, the identity floors,
the evidence in basedOn and the empty cases. They are in JavaScript because the thing under test is,
and because the people who own these rules read JavaScript.

**It is one file, run three ways**, so a page, a build and another repo cannot disagree
about which rules hold:

| | |
|---|---|
| `mvn test` | `JavaScriptRuleTest` boots the service and runs `node static/test/run.mjs` against it; a broken rule fails the build |
| `tests.html` | lists every rule, runs them in the browser against this service, shows the failing assertion inline |
| seq-taxonomy | the same file, against a `node:vm` sandbox, with no service needed |

Only `harness.mjs` differs between those — it supplies `test`, `assert`, `fixture` and
`runScript`. Here `runScript` is a real POST to `/api/scripts/execute`, so the rules are
exercised through the GraalJS context the service actually builds. `sequence-resolver.test.mjs`
and `builders.mjs` are mirrored from seq-taxonomy by its `build/build_examples.py`; edit them
there. `runner.mjs` is a ~90-line test registry and assertion shim, so there is nothing to
install and no bundler.

Run them by hand against a service on any port:

```bash
PRAGMA_URL=http://localhost:8080 node src/main/resources/static/test/run.mjs
```

**Add a test for every new rule before implementing it.**

Use `mvn clean test` after adding or removing an example: Maven copies resources into
`target/classes` but never deletes them, so a stale copy of a removed script makes
`ExamplesManifestTest` fail against a directory that no longer exists on disk. It also
only copies a resource when the source is newer, so a file edited directly in
`target/classes` is not restored by `process-resources` either.
