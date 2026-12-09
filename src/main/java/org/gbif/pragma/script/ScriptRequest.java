package org.gbif.pragma.script;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.validation.constraints.NotBlank;

/**
 * A script execution request.
 *
 * @param script the JavaScript source. It may define {@code function run(occurrence, context, hits)}, whose
 *     return value becomes the result; otherwise the value of the last expression is the result.
 * @param occurrence the occurrence record, exposed to the script as the global {@code occurrence}
 *     (mutable)
 * @param context extra data for the script, exposed as the global {@code context} (frozen)
 * @param hits sequence-search hits for the occurrence (rows of vsearch output, see {@code
 *     org.gbif.vsearch.Hit} in gbif-spark-batch), exposed as the global {@code hits} (frozen array)
 * @param timeoutMs optional wall-clock timeout, capped by {@code pragma.script.max-timeout-ms}
 */
public record ScriptRequest(
    @NotBlank String script,
    JsonNode occurrence,
    JsonNode context,
    JsonNode hits,
    Long timeoutMs) {}
