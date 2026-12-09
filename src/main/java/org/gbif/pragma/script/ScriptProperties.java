package org.gbif.pragma.script;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Limits applied to every script execution.
 *
 * @param defaultTimeoutMs wall-clock timeout used when the request does not specify one
 * @param maxTimeoutMs upper bound for a timeout requested by the caller
 * @param maxStatements maximum number of JS statements a single execution may run
 * @param maxOutputBytes maximum bytes captured from console.log / console.error
 * @param maxScriptLength maximum script source length in characters
 * @param maxConcurrent maximum number of scripts executing at the same time
 */
@ConfigurationProperties(prefix = "pragma.script")
public record ScriptProperties(
    long defaultTimeoutMs,
    long maxTimeoutMs,
    long maxStatements,
    int maxOutputBytes,
    int maxScriptLength,
    int maxConcurrent) {

  public ScriptProperties {
    if (defaultTimeoutMs <= 0) defaultTimeoutMs = 1_000;
    if (maxTimeoutMs <= 0) maxTimeoutMs = 10_000;
    if (maxStatements <= 0) maxStatements = 10_000_000;
    if (maxOutputBytes <= 0) maxOutputBytes = 64 * 1024;
    if (maxScriptLength <= 0) maxScriptLength = 100_000;
    if (maxConcurrent <= 0) maxConcurrent = 8;
  }
}
