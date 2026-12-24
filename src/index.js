/**
 * @module @djong/logger
 * Zero-dependency structured logger with automatic secret and PII redaction.
 */

export { createLogger, createMemoryTransport, LOG_LEVELS } from './logger.js';
export {
  redactValue,
  redactString,
  sanitizeLogMessage,
  DEFAULT_REDACT_KEYS,
  DEFAULT_REPLACEMENT,
} from './redact.js';
