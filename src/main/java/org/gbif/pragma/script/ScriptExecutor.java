package org.gbif.pragma.script;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.NullNode;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.EnvironmentAccess;
import org.graalvm.polyglot.HostAccess;
import org.graalvm.polyglot.PolyglotAccess;
import org.graalvm.polyglot.PolyglotException;
import org.graalvm.polyglot.ResourceLimits;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.SourceSection;
import org.graalvm.polyglot.Value;
import org.graalvm.polyglot.io.IOAccess;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.stereotype.Service;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Runs untrusted JavaScript snippets against an occurrence record in a GraalJS sandbox.
 *
 * <p>Each execution gets a fresh {@link Context} (no state leaks between requests) built from a
 * shared {@link Engine} (parsed code is cached across requests). The sandbox has no access to Java
 * classes, files, network, threads, processes or environment variables. Data crosses the boundary
 * only as JSON strings: the occurrence and context are parsed inside JS and the result is
 * serialized with {@code JSON.stringify} before it comes back.
 */
@Service
public class ScriptExecutor implements DisposableBean {

  private static final Logger log = LoggerFactory.getLogger(ScriptExecutor.class);

  static final String SNIPPET_NAME = "snippet.js";

  /**
   * Turns the JSON inputs into the globals {@code occurrence} (mutable), {@code context} and {@code
   * hits} (both frozen).
   */
  private static final String PRELUDE =
      """
      (function (occurrenceJson, contextJson, hitsJson) {
        const deepFreeze = (o) => {
          if (o && typeof o === 'object' && !Object.isFrozen(o)) {
            Object.freeze(o);
            Object.values(o).forEach(deepFreeze);
          }
          return o;
        };
        globalThis.occurrence = JSON.parse(occurrenceJson);
        globalThis.context = deepFreeze(JSON.parse(contextJson));
        globalThis.hits = deepFreeze(JSON.parse(hitsJson));
      })
      """;

  private static final String STRINGIFY =
      """
      (function (v) {
        const s = JSON.stringify(v === undefined ? null : v,
            (k, x) => typeof x === 'bigint' ? x.toString() : x);
        return s === undefined ? 'null' : s;
      })
      """;

  /**
   * Subscribes to a thenable and records the outcome in a plain state object. GraalJS runs pending
   * promise jobs when control returns to Java, so the state is final once this call returns.
   */
  private static final String SETTLE =
      """
      (function (v) {
        const s = { settled: false, failed: false, value: undefined, error: undefined };
        if (v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function') {
          Promise.resolve(v).then(
              (x) => { s.settled = true; s.value = x; },
              (e) => { s.settled = true; s.failed = true; s.error = e; });
        } else {
          s.settled = true;
          s.value = v;
        }
        return s;
      })
      """;

  /** Describes a rejection reason as {message, stack}; works for Error objects and plain values. */
  private static final String DESCRIBE_REJECTION =
      """
      (function (e) {
        const stack = e !== null && typeof e === 'object' && typeof e.stack === 'string' ? e.stack : '';
        return { message: String(e), stack };
      })
      """;

  private static final Pattern SNIPPET_FRAME =
      Pattern.compile(Pattern.quote(SNIPPET_NAME) + ":(\\d+)(?::(\\d+))?");

  private final ScriptProperties props;
  private final ObjectMapper mapper;
  private final Engine engine;
  private final ResourceLimits limits;
  private final Semaphore permits;
  private final ScheduledExecutorService watchdog =
      Executors.newSingleThreadScheduledExecutor(
          r -> {
            Thread t = new Thread(r, "script-watchdog");
            t.setDaemon(true);
            return t;
          });

  public ScriptExecutor(ScriptProperties props, ObjectMapper mapper) {
    this.props = props;
    this.mapper = mapper;
    this.engine =
        Engine.newBuilder("js")
            .option("engine.WarnInterpreterOnly", "false")
            .build();
    this.limits = ResourceLimits.newBuilder().statementLimit(props.maxStatements(), null).build();
    this.permits = new Semaphore(props.maxConcurrent(), true);
  }

  public ScriptResponse execute(ScriptRequest request) {
    if (request.script().length() > props.maxScriptLength()) {
      throw new IllegalArgumentException(
          "Script exceeds the maximum length of " + props.maxScriptLength() + " characters");
    }
    if (request.hits() != null && !request.hits().isNull() && !request.hits().isArray()) {
      throw new IllegalArgumentException("hits must be a JSON array");
    }
    long timeoutMs =
        Math.min(
            request.timeoutMs() == null || request.timeoutMs() <= 0
                ? props.defaultTimeoutMs()
                : request.timeoutMs(),
            props.maxTimeoutMs());

    try {
      if (!permits.tryAcquire(timeoutMs, TimeUnit.MILLISECONDS)) {
        throw new ExecutorBusyException();
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new ExecutorBusyException();
    }
    try {
      return run(request, timeoutMs);
    } finally {
      permits.release();
    }
  }

  private ScriptResponse run(ScriptRequest request, long timeoutMs) {
    long start = System.nanoTime();
    CappedOutputStream out = new CappedOutputStream(props.maxOutputBytes());
    AtomicBoolean timedOut = new AtomicBoolean(false);

    try (Context ctx = newContext(out)) {
      ScheduledFuture<?> killer =
          watchdog.schedule(
              () -> {
                timedOut.set(true);
                ctx.close(true); // cancels the running script from another thread
              },
              timeoutMs,
              TimeUnit.MILLISECONDS);
      try {
        ctx.eval("js", PRELUDE)
            .execute(
                toJson(request.occurrence(), "{}"),
                toJson(request.context(), "{}"),
                toJson(request.hits(), "[]"));

        Source source = Source.newBuilder("js", request.script(), SNIPPET_NAME).buildLiteral();
        Value result = ctx.eval(source);

        Value bindings = ctx.getBindings("js");
        Value runFn = bindings.getMember("run");
        if (runFn != null && runFn.canExecute()) {
          result =
              runFn.execute(
                  bindings.getMember("occurrence"),
                  bindings.getMember("context"),
                  bindings.getMember("hits"));
        }
        result = awaitIfPromise(ctx, result);

        Value stringify = ctx.eval("js", STRINGIFY);
        JsonNode resultJson = parse(stringify.execute(result).asString());
        JsonNode occurrenceJson = parse(stringify.execute(bindings.getMember("occurrence")).asString());
        killer.cancel(false);
        return new ScriptResponse(true, resultJson, occurrenceJson, out.text(), null, elapsed(start));
      } catch (ScriptFailure e) {
        killer.cancel(false);
        return new ScriptResponse(false, null, null, out.text(), e.error, elapsed(start));
      } catch (PolyglotException e) {
        killer.cancel(false);
        return new ScriptResponse(false, null, null, out.text(), toError(e, timedOut.get(), timeoutMs), elapsed(start));
      }
    } catch (PolyglotException e) {
      // closing a cancelled context can itself throw; the response above already covers it
      return new ScriptResponse(false, null, null, out.text(), toError(e, timedOut.get(), timeoutMs), elapsed(start));
    }
  }

  /**
   * If {@code value} is a Promise (e.g. from {@code async function run}), waits for it and returns
   * the resolved value. A rejection or a promise that can never settle becomes a {@link
   * ScriptFailure}.
   */
  private static Value awaitIfPromise(Context ctx, Value value) {
    Value state = ctx.eval("js", SETTLE).execute(value);
    if (!state.getMember("settled").asBoolean()) {
      throw new ScriptFailure(
          new ScriptResponse.ScriptError(
              "RUNTIME",
              "Promise never settled. Timers (setTimeout etc.) and I/O are not available, "
                  + "so only promises resolved by the script itself can complete.",
              null,
              null));
    }
    if (!state.getMember("failed").asBoolean()) {
      return state.getMember("value");
    }
    // A rejection has no PolyglotException, so take the location from the error's stack trace.
    Value info = ctx.eval("js", DESCRIBE_REJECTION).execute(state.getMember("error"));
    Integer line = null;
    Integer column = null;
    Matcher m = SNIPPET_FRAME.matcher(info.getMember("stack").asString());
    if (m.find()) {
      line = Integer.valueOf(m.group(1));
      column = m.group(2) == null ? null : Integer.valueOf(m.group(2));
    }
    throw new ScriptFailure(
        new ScriptResponse.ScriptError("RUNTIME", info.getMember("message").asString(), line, column));
  }

  private Context newContext(OutputStream out) {
    return Context.newBuilder("js")
        .engine(engine)
        .allowHostAccess(HostAccess.NONE)
        .allowHostClassLookup(className -> false)
        .allowHostClassLoading(false)
        .allowIO(IOAccess.NONE)
        .allowCreateThread(false)
        .allowCreateProcess(false)
        .allowNativeAccess(false)
        .allowEnvironmentAccess(EnvironmentAccess.NONE)
        .allowPolyglotAccess(PolyglotAccess.NONE)
        .resourceLimits(limits)
        .out(out)
        .err(out)
        .build();
  }

  private ScriptResponse.ScriptError toError(PolyglotException e, boolean timedOut, long timeoutMs) {
    String type;
    String message = e.getMessage();
    if (timedOut) {
      type = "TIMEOUT";
      message = "Script exceeded the time limit of " + timeoutMs + " ms";
    } else if (e.isResourceExhausted()) {
      type = "RESOURCE_LIMIT";
      message = "Script exceeded the limit of " + props.maxStatements() + " statements";
    } else if (e.isSyntaxError()) {
      type = "SYNTAX";
    } else if (e.isCancelled()) {
      type = "RESOURCE_LIMIT";
    } else if (e.isGuestException()) {
      type = "RUNTIME";
    } else {
      log.warn("Unexpected script engine failure", e);
      type = "INTERNAL";
    }

    Integer line = null;
    Integer column = null;
    SourceSection loc = e.getSourceLocation();
    if (loc != null && loc.isAvailable() && SNIPPET_NAME.equals(loc.getSource().getName())) {
      line = loc.getStartLine();
      column = loc.getStartColumn();
    }
    return new ScriptResponse.ScriptError(type, message, line, column);
  }

  private String toJson(JsonNode node, String fallback) {
    if (node == null || node.isNull() || node.isMissingNode()) {
      return fallback;
    }
    try {
      return mapper.writeValueAsString(node);
    } catch (JsonProcessingException e) {
      throw new IllegalArgumentException("Invalid JSON input", e);
    }
  }

  private JsonNode parse(String json) {
    try {
      return json == null ? NullNode.getInstance() : mapper.readTree(json);
    } catch (JsonProcessingException e) {
      throw new IllegalStateException("Script result is not valid JSON", e);
    }
  }

  private static long elapsed(long startNanos) {
    return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos);
  }

  @Override
  public void destroy() {
    watchdog.shutdownNow();
    engine.close();
  }

  /** Thrown when all execution slots stay busy for longer than the request timeout. */
  public static class ExecutorBusyException extends RuntimeException {
    public ExecutorBusyException() {
      super("Too many scripts running, try again later");
    }
  }

  /** A script failure detected outside of a PolyglotException, e.g. a rejected promise. */
  private static final class ScriptFailure extends RuntimeException {
    final ScriptResponse.ScriptError error;

    ScriptFailure(ScriptResponse.ScriptError error) {
      super(error.message(), null, false, false);
      this.error = error;
    }
  }

  /** Buffers console output up to a fixed size and silently drops the rest. */
  static final class CappedOutputStream extends OutputStream {
    private final ByteArrayOutputStream buffer = new ByteArrayOutputStream();
    private final int max;
    private boolean truncated;

    CappedOutputStream(int max) {
      this.max = max;
    }

    @Override
    public synchronized void write(int b) {
      if (buffer.size() < max) {
        buffer.write(b);
      } else {
        truncated = true;
      }
    }

    @Override
    public synchronized void write(byte[] b, int off, int len) {
      int room = max - buffer.size();
      if (len > room) {
        truncated = true;
      }
      if (room > 0) {
        buffer.write(b, off, Math.min(room, len));
      }
    }

    synchronized String text() {
      String s = buffer.toString(StandardCharsets.UTF_8);
      return truncated ? s + "\n…[output truncated]" : s;
    }
  }
}
