package org.gbif.pragma.script;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

/** Runs the bundled example scripts through the REST API. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ScriptControllerTest {

  @Autowired TestRestTemplate http;
  @Autowired ObjectMapper mapper;

  private ScriptResponse execute(String script, Long timeoutMs) throws IOException {
    ScriptRequest request =
        new ScriptRequest(
            script, example("occurrence.json"), example("context.json"), example("hits.json"), timeoutMs);
    ResponseEntity<ScriptResponse> res =
        http.postForEntity("/api/scripts/execute", request, ScriptResponse.class);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.OK);
    return res.getBody();
  }

  private JsonNode example(String name) throws IOException {
    return mapper.readTree(source(name));
  }

  private static String source(String name) throws IOException {
    try (InputStream in = new ClassPathResource("static/examples/" + name).getInputStream()) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
  }

  @Test
  void validateExamplePassesForCleanRecord() throws IOException {
    ScriptResponse res = execute(source("validate.js"), null);

    assertThat(res.success()).isTrue();
    assertThat(res.result().get("valid").asBoolean()).isTrue();
    assertThat(res.result().get("issues")).isEmpty();
    assertThat(res.logs()).contains("0 issue(s)");
  }

  @Test
  void normalizeExampleMutatesOccurrence() throws IOException {
    ScriptResponse res = execute(source("normalize.js"), null);

    assertThat(res.success()).isTrue();
    JsonNode occ = res.occurrence();
    assertThat(occ.get("scientificName").asText()).isEqualTo("Puma concolor (Linnaeus, 1771)");
    assertThat(occ.get("countryCode").asText()).isEqualTo("DK");
    assertThat(occ.get("individualCount").asInt()).isEqualTo(3);
    assertThat(occ.get("recordedBy")).hasSize(2);
    assertThat(occ.get("processedBy").asText()).isEqualTo("tester");
  }

  @Test
  void infiniteLoopTimesOut() throws IOException {
    ScriptResponse res = execute(source("infinite-loop.js"), 300L);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isIn("TIMEOUT", "RESOURCE_LIMIT");
  }

  @Test
  void javaInteropIsBlocked() throws IOException {
    ScriptResponse res = execute(source("sandbox-escape.js"), null);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isEqualTo("RUNTIME");
  }

  @Test
  void contextIsReadOnly() throws IOException {
    ScriptResponse res = execute("'use strict'; context.user = 'hacker';", null);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isEqualTo("RUNTIME");
    assertThat(res.error().line()).isEqualTo(1);
  }

  @Test
  void syntaxErrorReportsLine() throws IOException {
    ScriptResponse res = execute("const a = 1;\nconst = ;", null);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isEqualTo("SYNTAX");
    assertThat(res.error().line()).isEqualTo(2);
  }

  @Test
  void asyncExampleResolves() throws IOException {
    ScriptResponse res = execute(source("async.js"), null);

    assertThat(res.success()).isTrue();
    assertThat(res.result().get("matches").asBoolean()).isTrue();
    assertThat(res.result().get("expected").asText()).isEqualTo("Animalia");
    assertThat(res.logs()).contains("kingdom check");
  }

  @Test
  void promiseAsLastExpressionResolves() throws IOException {
    ScriptResponse res =
        execute("(async () => { occurrence.checked = true; return 42; })()", null);

    assertThat(res.success()).isTrue();
    assertThat(res.result().asInt()).isEqualTo(42);
    assertThat(res.occurrence().get("checked").asBoolean()).isTrue();
  }

  @Test
  void rejectedPromiseIsRuntimeErrorWithLine() throws IOException {
    ScriptResponse res =
        execute("async function run() {\n  await null;\n  throw new Error('boom');\n}", null);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isEqualTo("RUNTIME");
    assertThat(res.error().message()).contains("boom");
    assertThat(res.error().line()).isEqualTo(3);
  }

  @Test
  void neverSettlingPromiseIsError() throws IOException {
    ScriptResponse res = execute("new Promise(() => {})", null);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isEqualTo("RUNTIME");
    assertThat(res.error().message()).contains("never settled");
  }

  @Test
  void asyncInfiniteLoopTimesOut() throws IOException {
    ScriptResponse res = execute("async function run() { await null; while (true) {} }", 300L);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isIn("TIMEOUT", "RESOURCE_LIMIT");
  }

  @Test
  void sequenceResolverFindsSpeciesConsensus() throws IOException {
    ScriptResponse res = execute(source("sequence-resolver.js"), null);

    assertThat(res.success()).isTrue();
    assertThat(res.result().get("resolved").asBoolean()).isTrue();
    assertThat(res.result().get("rank").asText()).isEqualTo("species");
    assertThat(res.result().get("name").asText()).isEqualTo("Puma concolor");
    assertThat(res.result().get("hitCount").asInt()).isEqualTo(2); // the 92.4% hit is filtered out
    assertThat(res.occurrence().get("sequenceIdentification").get("name").asText())
        .isEqualTo("Puma concolor");
    assertThat(res.logs()).contains("2 of 3 hits pass");
  }

  @Test
  void sequenceResolverFallsBackToFamilyOnConflict() throws IOException {
    ObjectNode context = (ObjectNode) example("context.json");
    ((ObjectNode) context.get("sequence")).put("minIdentity", 90);
    ScriptRequest request =
        new ScriptRequest(
            source("sequence-resolver.js"), example("occurrence.json"), context, example("hits.json"), null);
    ScriptResponse res = http.postForObject("/api/scripts/execute", request, ScriptResponse.class);

    assertThat(res.success()).isTrue();
    assertThat(res.result().get("rank").asText()).isEqualTo("family");
    assertThat(res.result().get("name").asText()).isEqualTo("Felidae");
    assertThat(res.logs()).contains("conflict at species", "conflict at genus");
  }

  @Test
  void hitsAreGlobalAndReadOnly() throws IOException {
    ScriptResponse res = execute("hits.length", null);
    assertThat(res.result().asInt()).isEqualTo(3);

    res = execute("'use strict'; hits[0].identity = 0;", null);
    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isEqualTo("RUNTIME");
  }

  @Test
  void missingHitsDefaultToEmptyArray() {
    ScriptResponse res =
        http.postForObject(
            "/api/scripts/execute",
            new ScriptRequest("Array.isArray(hits) && hits.length === 0", null, null, null, null),
            ScriptResponse.class);
    assertThat(res.result().asBoolean()).isTrue();
  }

  @Test
  void nonArrayHitsIsBadRequest() {
    ResponseEntity<String> res =
        http.postForEntity(
            "/api/scripts/execute",
            new ScriptRequest("1", null, null, mapper.createObjectNode(), null),
            String.class);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
  }

  @Test
  void blankScriptIsBadRequest() {
    ResponseEntity<String> res =
        http.postForEntity("/api/scripts/execute", new ScriptRequest(" ", null, null, null, null), String.class);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
  }
}
