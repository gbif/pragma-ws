package org.gbif.pragma.script;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

/** Runs the bundled example scripts through the REST API. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ScriptControllerTest {

  // Deliberately inline rather than read from examples/: these tests cover the
  // runtime contract -- timeouts, the sandbox, promise handling, frozen globals
  // -- which has nothing to do with whichever examples the service happens to
  // ship. Pointing them at example data is what made deleting an example break
  // unrelated tests.
  private static final String OCCURRENCE =
      "{\"gbifID\":\"1\",\"scientificName\":\"Puma concolor\",\"countryCode\":\"DK\"}";
  private static final String CONTEXT = "{\"user\":\"tester\"}";
  private static final String HITS =
      "[{\"identity\":99.0},{\"identity\":98.0},{\"identity\":92.4}]";

  @Autowired TestRestTemplate http;
  @Autowired ObjectMapper mapper;

  private ScriptResponse execute(String script, Long timeoutMs) throws IOException {
    ScriptRequest request =
        new ScriptRequest(
            script, mapper.readTree(OCCURRENCE), mapper.readTree(CONTEXT),
            mapper.readTree(HITS), timeoutMs);
    ResponseEntity<ScriptResponse> res =
        http.postForEntity("/api/scripts/execute", request, ScriptResponse.class);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.OK);
    return res.getBody();
  }



  @Test
  void infiniteLoopTimesOut() throws IOException {
    ScriptResponse res = execute("while (true) {}", 300L);

    assertThat(res.success()).isFalse();
    assertThat(res.error().type()).isIn("TIMEOUT", "RESOURCE_LIMIT");
  }

  @Test
  void javaInteropIsBlocked() throws IOException {
    ScriptResponse res =
        execute("const File = Java.type('java.io.File');\nnew File('/etc/passwd').exists();", null);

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
