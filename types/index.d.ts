/**
 * Type declarations for @djong/logger.
 */

export type LogLevelName =
  | 'trace'
  | 'debug'
  | 'info'
  | 'warn'
  | 'error'
  | 'fatal'
  | 'silent';

export type LogFormat = 'json' | 'pretty';

export declare const LOG_LEVELS: Readonly<{
  trace: 10;
  debug: 20;
  info: 30;
  warn: 40;
  error: 50;
  fatal: 60;
  silent: number;
}>;

export declare const DEFAULT_REDACT_KEYS: readonly string[];
export declare const DEFAULT_REPLACEMENT: string;

export interface RedactOptions {
  /** Additional case-insensitive object keys to redact. */
  redactKeys?: readonly string[];
  /** Alias for `redactKeys` when passed inside `createLogger({ redact })`. */
  keys?: readonly string[];
  /** Replacement string for redacted values. Defaults to `"[REDACTED]"`. */
  replacement?: string;
  /** Whether to include `stack` when serializing `Error` instances. Defaults to `true`. */
  includeStack?: boolean;
  /** Maximum object traversal depth before emitting `"[MaxDepth]"`. Defaults to `16`. */
  maxDepth?: number;
  /** Whether to scan string values for inline secret patterns. Defaults to `true`. */
  redactStrings?: boolean;
  /** Whether redaction is enabled. Defaults to `true`. */
  enabled?: boolean;
  /** Additional custom regular expressions to redact inside string values. */
  patterns?: readonly RegExp[];
}

export interface LogRecord {
  ts: string;
  level: Exclude<LogLevelName, 'silent'>;
  msg: string;
  service?: string;
  trace_id?: string;
  span_id?: string;
  [key: string]: unknown;
}

export interface WritableStreamLike {
  write(chunk: string): unknown;
}

export interface LogTransport {
  write(line: string, record: LogRecord): void;
}

export type LogTransportFn = (line: string, record: LogRecord) => void;

export interface MemoryTransport extends LogTransport {
  readonly entries: LogRecord[];
  readonly lines: string[];
  clear(): void;
}

export interface LoggerOptions {
  level?: LogLevelName | number;
  format?: LogFormat;
  service?: string;
  bindings?: Record<string, unknown>;
  redact?: boolean | RedactOptions;
  includeStack?: boolean;
  timestamp?: () => string;
  stream?: WritableStreamLike;
  errorStream?: WritableStreamLike;
  transport?: LogTransport | LogTransportFn;
}

export interface TimerEnd {
  (extraFields?: Record<string, unknown>): number;
  end(extraFields?: Record<string, unknown>): number;
}

export interface LogMethod {
  (msg: string, fieldsOrError?: Record<string, unknown> | Error | unknown): LogRecord | undefined;
  (fields: Record<string, unknown>, msg?: string): LogRecord | undefined;
  (error: Error, msg?: string): LogRecord | undefined;
}

export interface Logger {
  readonly level: LogLevelName;
  isLevelEnabled(level: LogLevelName | number): boolean;
  trace: LogMethod;
  debug: LogMethod;
  info: LogMethod;
  warn: LogMethod;
  error: LogMethod;
  fatal: LogMethod;
  child(bindings?: Record<string, unknown>): Logger;
  withTrace(traceId: string, spanId?: string): Logger;
  time(label: string, initialFields?: Record<string, unknown>, level?: LogLevelName): TimerEnd;
}

export declare function createLogger(options?: LoggerOptions): Logger;
export declare function createMemoryTransport(): MemoryTransport;
export declare function redactValue<T = unknown>(val: T, opts?: RedactOptions): unknown;
export declare function redactString(
  input: string,
  opts?: Pick<RedactOptions, 'replacement' | 'patterns'>
): string;
export declare function sanitizeLogMessage(message: unknown): string;
