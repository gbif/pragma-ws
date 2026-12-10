package org.gbif.pragma.script;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

/**
 * The selection rules, tested by the JavaScript suite under
 * {@code static/test/} against this running service.
 *
 * <p>Those tests are the same file as in the seq-taxonomy repo and the same file the browser
 * test page runs, so there is one definition of each rule rather than one per language. They
 * are written in JavaScript because the thing under test is, and because the people who own
 * these rules read JavaScript.
 *
 * <p>This class exists so {@code mvn test} fails when a rule breaks: it boots the service,
 * points node at it and checks the exit code. Add new rule tests to
 * {@code sequence-resolver.test.mjs}, not here.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class JavaScriptRuleTest {

  /** Run from the sources, not target/classes, so an edit is tested without a rebuild. */
  private static final Path RUNNER = Path.of("src/main/resources/static/test/run.mjs");

  @LocalServerPort int port;

  @Test
  void theSelectionRuleSuitePasses() throws Exception {
    assertThat(Files.exists(RUNNER)).as("missing %s", RUNNER.toAbsolutePath()).isTrue();

    ProcessBuilder node = new ProcessBuilder("node", RUNNER.toString());
    node.environment().put("PRAGMA_URL", "http://localhost:" + port);
    node.redirectErrorStream(true);

    Process process;
    try {
      process = node.start();
    } catch (IOException e) {
      // Not a skip: a suite nobody can run is a suite nobody is protected by.
      fail("node is required to run the selection rule tests (%s): %s", RUNNER, e.getMessage());
      return;
    }

    String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
    if (!process.waitFor(2, TimeUnit.MINUTES)) {
      process.destroyForcibly();
      fail("the selection rule tests did not finish within two minutes:%n%s", output);
    }

    assertThat(process.exitValue()).as("selection rule tests:%n%s", output).isZero();
  }
}
