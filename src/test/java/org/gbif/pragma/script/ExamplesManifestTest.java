package org.gbif.pragma.script;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

/**
 * Runs every case listed in {@code examples/examples.json} through the REST API.
 *
 * <p>The UI builds its two dropdowns from that manifest, so this is what stops the manifest, the
 * files on disk and the behaviour they claim from drifting apart. A case is expected to succeed
 * unless it declares {@code "expect": "error"}.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ExamplesManifestTest {

  private static final String EXAMPLES = "static/examples/";

  @Autowired TestRestTemplate http;
  @Autowired ObjectMapper mapper;

  static String source(String path) throws IOException {
    try (InputStream in = new ClassPathResource(EXAMPLES + path).getInputStream()) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
  }

  JsonNode json(String path) throws IOException {
    return mapper.readTree(source(path));
  }

  List<JsonNode> manifest() throws IOException {
    List<JsonNode> out = new ArrayList<>();
    json("examples.json").forEach(out::add);
    return out;
  }

  @TestFactory
  Stream<DynamicTest> everyCaseRunsAsTheManifestSaysItWill() throws IOException {
    List<DynamicTest> tests = new ArrayList<>();
    for (JsonNode example : manifest()) {
      String script = example.get("script").asText();
      for (JsonNode c : example.get("cases")) {
        String label = c.get("label").asText();
        tests.add(
            DynamicTest.dynamicTest(
                script + " — " + label,
                () -> {
                  ScriptRequest request =
                      new ScriptRequest(
                          source(script),
                          json(c.get("occurrence").asText()),
                          json(c.get("context").asText()),
                          json(c.get("hits").asText()),
                          c.has("timeoutMs") ? c.get("timeoutMs").asLong() : null);

                  ResponseEntity<ScriptResponse> res =
                      http.postForEntity("/api/scripts/execute", request, ScriptResponse.class);
                  assertThat(res.getStatusCode()).isEqualTo(HttpStatus.OK);

                  boolean expectError =
                      c.has("expect") && "error".equals(c.get("expect").asText());
                  assertThat(res.getBody().success())
                      .as("%s / %s", script, label)
                      .isEqualTo(!expectError);
                }));
      }
    }
    return tests.stream();
  }

  @Test
  void everyExampleScriptIsListedInTheManifest() throws IOException {
    List<String> listed =
        manifest().stream().map(e -> e.get("script").asText()).collect(Collectors.toList());

    Resource[] found =
        new PathMatchingResourcePatternResolver()
            .getResources("classpath:" + EXAMPLES + "*.js");
    List<String> onDisk =
        Stream.of(found).map(Resource::getFilename).sorted().collect(Collectors.toList());

    assertThat(listed).containsExactlyInAnyOrderElementsOf(onDisk);
  }
}
