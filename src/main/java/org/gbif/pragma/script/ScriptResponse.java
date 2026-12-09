package org.gbif.pragma.script;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.JsonNode;

/**
 * Outcome of a script execution.
 *
 * @param success true when the script completed without error
 * @param result the script's return value (from {@code run(...)} or the last expression)
 * @param occurrence the occurrence after the script ran, including any changes it made
 * @param logs everything the script wrote with console.log / console.error
 * @param error error details when {@code success} is false
 * @param durationMs wall-clock execution time
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record ScriptResponse(
    boolean success,
    JsonNode result,
    JsonNode occurrence,
    String logs,
    ScriptError error,
    long durationMs) {

  /**
   * @param type SYNTAX, RUNTIME, TIMEOUT, RESOURCE_LIMIT or INTERNAL
   * @param line 1-based line in the script, when known
   */
  @JsonInclude(JsonInclude.Include.NON_NULL)
  public record ScriptError(String type, String message, Integer line, Integer column) {}
}
