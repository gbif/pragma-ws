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

Example scripts live in `src/main/resources/static/examples/`, listed in
`examples/examples.json`. Each entry names a script and one or more **cases**, and each
case names its own `occurrence`, `context` and `hits` — so one script can be shown
against several inputs. The UI builds its two dropdowns from that manifest: pick a
script, then pick a case.

| Script | Shows |
|---|---|
| `validate.js` | `run(occurrence, context)` returns quality issues |
| `normalize.js` | changes the occurrence in place; the last expression is the result |
| `async.js` | `async function run(...)` with `await` |
| `sequence-resolver.js` | resolves the lowest agreeing rank from `hits` above identity/coverage thresholds |
| `dna-identification.js` | the production selection rule, over four cases (see below) |
| `infinite-loop.js` | the execution limits stopping a runaway script |
| `sandbox-escape.js` | Java access is blocked |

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
| Two genes disagree | COI says *Camponotus repens*, 12S says *C. grandidieri* → genus *Camponotus* |
| One gene | → species *Camponotus repens* |
| Gene with no reference coverage | H3, which the index does not cover → `null` with reason `NO_MATCHES` |
| Two species tied on one sequence | *Clupea harengus* and *C. pallasii* both at 98.5% with two differences each → genus *Clupea* |

Run an example against a running server:

```bash
scripts/run-example.sh --list                           # every script and case
scripts/run-example.sh validate.js
scripts/run-example.sh dna-identification.js 3          # a case by index
scripts/run-example.sh dna-identification.js tie        # or by label substring
scripts/run-example.sh path/to/my-script.js '' http://localhost:8080
```

`mvn test` runs three suites over the REST API: `ScriptControllerTest` (the runtime
contract), `ExamplesManifestTest` (every case in the manifest runs as it says it will, and
no example script is missing from the manifest) and `DnaIdentificationExampleTest` (each DNA
case still reaches the answer its label claims).
