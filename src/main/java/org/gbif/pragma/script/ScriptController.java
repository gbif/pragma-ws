package org.gbif.pragma.script;

import jakarta.validation.Valid;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/scripts")
public class ScriptController {

  private final ScriptExecutor executor;

  public ScriptController(ScriptExecutor executor) {
    this.executor = executor;
  }

  /**
   * Runs a snippet. Script errors (syntax, runtime, timeout) return 200 with {@code success=false}
   * so callers can show them; only invalid requests return 4xx.
   */
  @PostMapping("/execute")
  public ScriptResponse execute(@Valid @RequestBody ScriptRequest request) {
    return executor.execute(request);
  }

  @ExceptionHandler(IllegalArgumentException.class)
  public ResponseEntity<Map<String, String>> badRequest(IllegalArgumentException e) {
    return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
  }

  @ExceptionHandler(ScriptExecutor.ExecutorBusyException.class)
  public ResponseEntity<Map<String, String>> busy(ScriptExecutor.ExecutorBusyException e) {
    return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of("error", e.getMessage()));
  }
}
