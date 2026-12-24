/**
 * @module @djong/logger/logger
 * Structured logger implementation with child contexts, OpenTelemetry trace helpers,
 * timers, pluggable transports, and automatic secret/PII redaction.
 */

import { performance } from 'node:perf_hooks';
import { redactString, redactValue, sanitizeLogMessage } from './redact.js';

/**
 * Standard numeric log level thresholds.
 * @type {Readonly<{ trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: number }>}
 */
export const LOG_LEVELS = Object.freeze({
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Infinity,
});

/**
 * Reverse lookup from numeric severity to lowercase level name.
 * @type {Readonly<Record<number, string>>}
 */
const LEVEL_NAMES = Object.freeze({
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
});

/**
 * Resolves a level name or numeric threshold into a valid numeric level.
 *
 * @param {string | number | undefined} level - Desired log level.
 * @returns {number} Numeric log level threshold.
 * @throws {RangeError} When an unsupported level name or number is provided.
 */
function resolveLevel(level) {
  if (level === undefined) {
    return LOG_LEVELS.info;
  }

  if (typeof level === 'number') {
    if (level === Infinity || Object.prototype.hasOwnProperty.call(LEVEL_NAMES, level)) {
      return level;
    }
    throw new RangeError(`Unsupported numeric log level: ${level}`);
  }

  if (typeof level === 'string') {
    const normalized = level.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(LOG_LEVELS, normalized)) {
      return LOG_LEVELS[normalized];
    }
  }

  throw new RangeError(`Unsupported log level: ${String(level)}`);
}

/**
 * Normalizes logger redaction configuration into options accepted by `redactValue`.
 *
 * @param {boolean | object | undefined} redact - Redaction config option.
 * @param {boolean | undefined} includeStack - Top-level includeStack fallback.
 * @returns {object} Normalized redaction options.
 */
function normalizeRedactOptions(redact, includeStack) {
  if (redact === false) {
    return {
      enabled: false,
      includeStack: includeStack !== false,
    };
  }

  if (redact && typeof redact === 'object') {
    return {
      enabled: redact.enabled !== false,
      redactKeys: redact.redactKeys ?? redact.keys,
      replacement: redact.replacement,
      includeStack: redact.includeStack ?? (includeStack !== false),
      maxDepth: redact.maxDepth,
      redactStrings: redact.redactStrings,
      patterns: redact.patterns,
    };
  }

  return {
    enabled: true,
    includeStack: includeStack !== false,
  };
}

/**
 * Parses flexible logger method arguments into a message string and a fields object.
 * Supports:
 * - `log(msg)`
 * - `log(msg, fields)`
 * - `log(msg, error)`
 * - `log(fields, msg)`
 * - `log(error, msg)`
 *
 * @param {unknown} first - First argument passed to a log method.
 * @param {unknown} [second] - Optional second argument.
 * @returns {{ msg: string, fields: Record<string, unknown> }} Normalized message and fields.
 */
function parseLogArgs(first, second) {
  if (typeof first === 'string') {
    if (second instanceof Error) {
      return { msg: first, fields: { err: second } };
    }
    if (second && typeof second === 'object' && !Array.isArray(second)) {
      return { msg: first, fields: /** @type {Record<string, unknown>} */ (second) };
    }
    if (second !== undefined) {
      return { msg: first, fields: { detail: second } };
    }
    return { msg: first, fields: {} };
  }

  if (first instanceof Error) {
    const msg = typeof second === 'string' ? second : first.message;
    return { msg, fields: { err: first } };
  }

  if (first && typeof first === 'object' && !Array.isArray(first)) {
    const msg = typeof second === 'string' ? second : '';
    return { msg, fields: /** @type {Record<string, unknown>} */ (first) };
  }

  if (first === undefined && second === undefined) {
    return { msg: '', fields: {} };
  }

  return { msg: String(first), fields: {} };
}

/**
 * Formats a structured log record into a single human-readable pretty line.
 *
 * @param {Record<string, unknown>} record - Redacted structured log record.
 * @returns {string} Formatted single-line output.
 */
function formatPretty(record) {
  const parts = [];

  if (typeof record.ts === 'string') {
    parts.push(record.ts);
  }

  const levelLabel = typeof record.level === 'string' ? record.level.toUpperCase() : 'INFO';
  parts.push(`[${levelLabel}]`);

  if (typeof record.service === 'string' && record.service.length > 0) {
    parts.push(`(${record.service})`);
  }

  const traceParts = [];
  if (typeof record.trace_id === 'string' && record.trace_id.length > 0) {
    traceParts.push(`trace=${record.trace_id}`);
  }
  if (typeof record.span_id === 'string' && record.span_id.length > 0) {
    traceParts.push(`span=${record.span_id}`);
  }
  if (traceParts.length > 0) {
    parts.push(`[${traceParts.join(' ')}]`);
  }

  if (typeof record.msg === 'string' && record.msg.length > 0) {
    parts.push(record.msg);
  }

  /** @type {Record<string, unknown>} */
  const extra = {};
  let hasExtra = false;
  for (const [key, value] of Object.entries(record)) {
    if (
      key === 'ts' ||
      key === 'level' ||
      key === 'msg' ||
      key === 'service' ||
      key === 'trace_id' ||
      key === 'span_id'
    ) {
      continue;
    }
    extra[key] = value;
    hasExtra = true;
  }

  if (hasExtra) {
    parts.push(JSON.stringify(extra));
  }

  return parts.join(' ');
}

/**
 * Creates an in-memory transport for zero-setup unit testing and log assertions.
 *
 * @returns {{
 *   entries: Record<string, unknown>[],
 *   lines: string[],
 *   write: (line: string, record: Record<string, unknown>) => void,
 *   clear: () => void
 * }} In-memory transport instance.
 */
export function createMemoryTransport() {
  /** @type {Record<string, unknown>[]} */
  const entries = [];
  /** @type {string[]} */
  const lines = [];

  return {
    entries,
    lines,
    /**
     * Captures a formatted log line and its structured record in memory.
     *
     * @param {string} line - Formatted output line without trailing newline.
     * @param {Record<string, unknown>} record - Structured log record.
     */
    write(line, record) {
      lines.push(line);
      entries.push(record);
    },
    /**
     * Clears all captured log entries and lines.
     */
    clear() {
      entries.length = 0;
      lines.length = 0;
    },
  };
}

/**
 * Writes a formatted log line to the configured transport or output stream.
 *
 * @param {object} config - Internal logger configuration.
 * @param {number} levelNum - Numeric severity of the log record.
 * @param {string} line - Formatted output line without trailing newline.
 * @param {Record<string, unknown>} record - Redacted structured record.
 */
function dispatchOutput(config, levelNum, line, record) {
  if (typeof config.transport === 'function') {
    config.transport(line, record);
    return;
  }

  if (config.transport && typeof config.transport.write === 'function') {
    config.transport.write(line, record);
    return;
  }

  const targetStream =
    levelNum >= LOG_LEVELS.error
      ? (config.errorStream ?? config.stream ?? process.stderr)
      : (config.stream ?? process.stdout);

  targetStream.write(`${line}\n`);
}

/**
 * Internal factory used by `createLogger` and `.child()` to construct a logger instance.
 *
 * @param {object} config - Normalized internal logger configuration.
 * @param {Record<string, unknown>} bindings - Inherited contextual fields.
 * @returns {object} Logger instance.
 */
function buildLogger(config, bindings) {
  /**
   * Emits a log entry at the specified numeric severity if enabled.
   *
   * @param {number} levelNum - Numeric severity level.
   * @param {unknown} first - Message string, fields object, or Error.
   * @param {unknown} [second] - Optional fields object, Error, or message string.
   * @returns {Record<string, unknown> | undefined} Emitted record, or undefined when filtered out.
   */
  function emit(levelNum, first, second) {
    if (levelNum < config.levelNum) {
      return undefined;
    }

    const { msg, fields } = parseLogArgs(first, second);
    const sanitizedMsg = sanitizeLogMessage(msg);
    const finalMsg =
      config.redactOptions.enabled && config.redactOptions.redactStrings !== false
        ? redactString(sanitizedMsg, config.redactOptions)
        : sanitizedMsg;

    const merged = { ...bindings, ...fields };
    const redactedFields = /** @type {Record<string, unknown>} */ (
      redactValue(merged, config.redactOptions)
    );

    /** @type {Record<string, unknown>} */
    const record = {
      ts: config.timestamp(),
      level: LEVEL_NAMES[levelNum],
    };

    if (config.service !== undefined) {
      record.service = config.service;
    }

    if (redactedFields.trace_id !== undefined) {
      record.trace_id = redactedFields.trace_id;
    }

    if (redactedFields.span_id !== undefined) {
      record.span_id = redactedFields.span_id;
    }

    record.msg = finalMsg;

    for (const [key, value] of Object.entries(redactedFields)) {
      if (key === 'trace_id' || key === 'span_id' || key === 'ts' || key === 'level' || key === 'msg' || key === 'service') {
        continue;
      }
      record[key] = value;
    }

    const line = config.format === 'pretty' ? formatPretty(record) : JSON.stringify(record);
    dispatchOutput(config, levelNum, line, record);
    return record;
  }

  /**
   * Checks whether a given log level would be emitted by this logger.
   *
   * @param {string | number} level - Level name or numeric severity.
   * @returns {boolean} True if messages at the level are enabled.
   */
  function isLevelEnabled(level) {
    return resolveLevel(level) >= config.levelNum;
  }

  /**
   * Creates a child logger that inherits this logger's configuration, redaction
   * settings, transport, and bindings, merged with additional context fields.
   *
   * @param {Record<string, unknown>} [childBindings={}] - Contextual fields to bind.
   * @returns {object} Child logger instance.
   */
  function child(childBindings = {}) {
    const nextBindings =
      childBindings && typeof childBindings === 'object'
        ? { ...bindings, ...childBindings }
        : { ...bindings };
    return buildLogger(config, nextBindings);
  }

  /**
   * Creates a child logger enriched with OpenTelemetry-compatible trace context.
   *
   * @param {string} traceId - OpenTelemetry trace identifier (`trace_id`).
   * @param {string} [spanId] - Optional OpenTelemetry span identifier (`span_id`).
   * @returns {object} Child logger bound with trace context.
   */
  function withTrace(traceId, spanId) {
    /** @type {Record<string, unknown>} */
    const traceBindings = { trace_id: traceId };
    if (spanId !== undefined) {
      traceBindings.span_id = spanId;
    }
    return child(traceBindings);
  }

  /**
   * Starts a high-resolution timer for a labeled operation. Calling the returned
   * `end` function (or `timer.end(extraFields)`) logs the completed operation
   * with `durationMs`.
   *
   * @param {string} label - Descriptive label for the timed operation.
   * @param {Record<string, unknown>} [initialFields={}] - Optional fields included when the timer finishes.
   * @param {string} [level='info'] - Log level used when recording the duration.
   * @returns {((extraFields?: Record<string, unknown>) => number) & { end: (extraFields?: Record<string, unknown>) => number }} Timer finisher function.
   */
  function time(label, initialFields = {}, level = 'info') {
    const start = performance.now();
    const targetLevel = resolveLevel(level);

    /**
     * Stops the timer, logs the elapsed duration in milliseconds, and returns `durationMs`.
     *
     * @param {Record<string, unknown>} [extraFields={}] - Additional fields to merge into the log entry.
     * @returns {number} Elapsed duration in milliseconds (rounded to 3 decimal places).
     */
    function end(extraFields = {}) {
      const durationMs = Number((performance.now() - start).toFixed(3));
      const fields = {
        ...(initialFields && typeof initialFields === 'object' ? initialFields : {}),
        ...(extraFields && typeof extraFields === 'object' ? extraFields : {}),
        durationMs,
      };
      emit(targetLevel, label, fields);
      return durationMs;
    }

    end.end = end;
    return end;
  }

  return Object.freeze({
    level: config.levelName,
    isLevelEnabled,
    /**
     * Logs a message at `trace` (10) severity.
     * @param {unknown} first - Message string, fields object, or Error.
     * @param {unknown} [second] - Optional fields object, Error, or message string.
     */
    trace(first, second) {
      return emit(LOG_LEVELS.trace, first, second);
    },
    /**
     * Logs a message at `debug` (20) severity.
     * @param {unknown} first - Message string, fields object, or Error.
     * @param {unknown} [second] - Optional fields object, Error, or message string.
     */
    debug(first, second) {
      return emit(LOG_LEVELS.debug, first, second);
    },
    /**
     * Logs a message at `info` (30) severity.
     * @param {unknown} first - Message string, fields object, or Error.
     * @param {unknown} [second] - Optional fields object, Error, or message string.
     */
    info(first, second) {
      return emit(LOG_LEVELS.info, first, second);
    },
    /**
     * Logs a message at `warn` (40) severity.
     * @param {unknown} first - Message string, fields object, or Error.
     * @param {unknown} [second] - Optional fields object, Error, or message string.
     */
    warn(first, second) {
      return emit(LOG_LEVELS.warn, first, second);
    },
    /**
     * Logs a message at `error` (50) severity.
     * @param {unknown} first - Message string, fields object, or Error.
     * @param {unknown} [second] - Optional fields object, Error, or message string.
     */
    error(first, second) {
      return emit(LOG_LEVELS.error, first, second);
    },
    /**
     * Logs a message at `fatal` (60) severity.
     * @param {unknown} first - Message string, fields object, or Error.
     * @param {unknown} [second] - Optional fields object, Error, or message string.
     */
    fatal(first, second) {
      return emit(LOG_LEVELS.fatal, first, second);
    },
    child,
    withTrace,
    time,
  });
}

/**
 * Creates a structured logger instance with automatic secret/PII redaction.
 *
 * @param {object} [options={}] - Logger configuration options.
 * @param {'trace'|'debug'|'info'|'warn'|'error'|'fatal'|'silent'|number} [options.level='info'] - Minimum severity threshold.
 * @param {'json'|'pretty'} [options.format='json'] - Output serialization format.
 * @param {string} [options.service] - Optional service identifier included in every record.
 * @param {Record<string, unknown>} [options.bindings] - Initial context fields attached to every record.
 * @param {boolean | object} [options.redact=true] - Redaction toggle or detailed redaction options.
 * @param {boolean} [options.includeStack=true] - Whether Error serialization includes stack traces.
 * @param {() => string} [options.timestamp] - Custom timestamp generator returning an ISO-8601 string.
 * @param {{ write: (chunk: string) => unknown }} [options.stream] - Writable stream for log output.
 * @param {{ write: (chunk: string) => unknown }} [options.errorStream] - Writable stream for `error` and `fatal` records.
 * @param {{ write: (line: string, record: Record<string, unknown>) => void } | ((line: string, record: Record<string, unknown>) => void)} [options.transport] - Pluggable transport overriding streams.
 * @returns {object} Configured logger instance.
 */
export function createLogger(options = {}) {
  const levelNum = resolveLevel(options.level);
  const levelName = levelNum === Infinity ? 'silent' : LEVEL_NAMES[levelNum];
  const format = options.format ?? 'json';

  if (format !== 'json' && format !== 'pretty') {
    throw new RangeError(`Unsupported log format: ${String(format)}`);
  }

  const config = {
    levelNum,
    levelName,
    format,
    service: typeof options.service === 'string' && options.service.length > 0 ? options.service : undefined,
    redactOptions: normalizeRedactOptions(options.redact, options.includeStack),
    timestamp: typeof options.timestamp === 'function' ? options.timestamp : () => new Date().toISOString(),
    stream: options.stream,
    errorStream: options.errorStream,
    transport: options.transport,
  };

  const initialBindings =
    options.bindings && typeof options.bindings === 'object' ? { ...options.bindings } : {};

  return buildLogger(config, initialBindings);
}
