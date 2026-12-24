/**
 * @module @djong/logger/redact
 * Deep circular-reference-safe serializer and secret/PII redactor.
 */

/**
 * Default replacement placeholder for redacted secrets and sensitive fields.
 * @type {string}
 */
export const DEFAULT_REPLACEMENT = '[REDACTED]';

/**
 * Default case-insensitive object key names whose values are automatically redacted.
 * @type {readonly string[]}
 */
export const DEFAULT_REDACT_KEYS = Object.freeze([
  'password',
  'passwd',
  'secret',
  'token',
  'authorization',
  'cookie',
  'set-cookie',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'access_token',
  'refresh_token',
  'creditcard',
  'ssn',
]);

/**
 * Built-in inline secret detection rules applied to string values.
 * @type {readonly { pattern: RegExp, replace: (replacement: string) => string }[]}
 */
const INLINE_SECRET_RULES = Object.freeze([
  {
    // PEM-encoded private keys (RSA, EC, OPENSSH, PKCS#8, etc.)
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: (replacement) => replacement,
  },
  {
    // HTTP Bearer tokens (including JWTs or opaque tokens)
    pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replace: (replacement) => `Bearer ${replacement}`,
  },
  {
    // Three-part JSON Web Tokens (header.payload.signature)
    pattern: /\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g,
    replace: (replacement) => replacement,
  },
  {
    // Classic GitHub personal access, OAuth, user-to-server, and refresh tokens
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replace: (replacement) => replacement,
  },
  {
    // Fine-grained GitHub personal access tokens
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replace: (replacement) => replacement,
  },
  {
    // AWS IAM / STS access key IDs
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: (replacement) => replacement,
  },
  {
    // OpenAI API keys (standard and project-scoped)
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: (replacement) => replacement,
  },
]);

/**
 * Normalizes a key name for separator-agnostic, case-insensitive comparison.
 *
 * @param {string} key - The object property name to normalize.
 * @returns {string} Lowercased key with dashes and underscores removed.
 */
function normalizeKey(key) {
  return String(key).toLowerCase().replace(/[-_]/g, '');
}

/**
 * Builds fast lookup sets for sensitive key matching.
 *
 * @param {readonly string[]} [customKeys=[]] - Additional key names to redact.
 * @returns {{ exact: Set<string>, normalized: Set<string> }} Lookup sets.
 */
function buildKeyMatcher(customKeys = []) {
  const exact = new Set();
  const normalized = new Set();

  for (const key of DEFAULT_REDACT_KEYS) {
    const lower = key.toLowerCase();
    exact.add(lower);
    normalized.add(normalizeKey(lower));
  }

  if (Array.isArray(customKeys)) {
    for (const key of customKeys) {
      if (typeof key === 'string' && key.length > 0) {
        const lower = key.toLowerCase();
        exact.add(lower);
        normalized.add(normalizeKey(lower));
      }
    }
  }

  return { exact, normalized };
}

/**
 * Checks whether an object property key should be redacted.
 *
 * @param {string} key - The property key to evaluate.
 * @param {{ exact: Set<string>, normalized: Set<string> }} matcher - Precomputed key lookup sets.
 * @returns {boolean} True when the key matches a sensitive field name.
 */
function isSensitiveKey(key, matcher) {
  const lower = key.toLowerCase();
  return matcher.exact.has(lower) || matcher.normalized.has(normalizeKey(lower));
}

/**
 * Redacts inline secret patterns (Bearer tokens, JWTs, GitHub PATs, AWS keys,
 * OpenAI keys, PEM private keys, and optional custom patterns) inside a string.
 *
 * @param {string} input - The input string to inspect.
 * @param {object} [opts={}] - Redaction options.
 * @param {string} [opts.replacement='[REDACTED]'] - Replacement token.
 * @param {readonly RegExp[]} [opts.patterns] - Additional custom regex patterns to redact.
 * @returns {string} The redacted string.
 */
export function redactString(input, opts = {}) {
  if (typeof input !== 'string' || input.length === 0) {
    return input;
  }

  const replacement = typeof opts.replacement === 'string' ? opts.replacement : DEFAULT_REPLACEMENT;
  let result = input;

  for (const rule of INLINE_SECRET_RULES) {
    result = result.replace(rule.pattern, rule.replace(replacement));
  }

  if (Array.isArray(opts.patterns)) {
    for (const pattern of opts.patterns) {
      if (pattern instanceof RegExp) {
        const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
        const globalPattern = new RegExp(pattern.source, flags);
        result = result.replace(globalPattern, replacement);
      }
    }
  }

  return result;
}

/**
 * Sanitizes a single-line log message by neutralizing CR/LF log-injection
 * sequences and stripping non-printable ASCII control characters.
 *
 * @param {unknown} message - Raw log message value.
 * @returns {string} Single-line sanitized message string.
 */
export function sanitizeLogMessage(message) {
  if (message === undefined || message === null) {
    return '';
  }

  const raw = typeof message === 'string' ? message : String(message);
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

/**
 * Serializes an Error instance into a plain JSON-safe object with redaction.
 *
 * @param {Error} err - Error instance to serialize.
 * @param {object} state - Internal traversal state.
 * @param {number} depth - Current recursion depth.
 * @returns {Record<string, unknown>} Serialized error object.
 */
function serializeError(err, state, depth) {
  /** @type {Record<string, unknown>} */
  const out = {
    name: err.name || 'Error',
    message: state.redactStrings
      ? redactString(String(err.message ?? ''), state)
      : String(err.message ?? ''),
  };

  if ('code' in err && err.code !== undefined) {
    out.code = walk(err.code, state, depth + 1);
  }

  if (state.includeStack && typeof err.stack === 'string') {
    out.stack = state.redactStrings ? redactString(err.stack, state) : err.stack;
  }

  if ('cause' in err && err.cause !== undefined) {
    out.cause = walk(err.cause, state, depth + 1);
  }

  for (const key of Object.keys(err)) {
    if (key === 'name' || key === 'message' || key === 'stack' || key === 'code' || key === 'cause') {
      continue;
    }
    if (state.redactEnabled && isSensitiveKey(key, state.matcher)) {
      out[key] = state.replacement;
    } else {
      out[key] = walk(err[key], state, depth + 1);
    }
  }

  return out;
}

/**
 * Recursively serializes and redacts a value while guarding against circular
 * references, BigInt values, Errors, Maps, Sets, and excessive nesting depth.
 *
 * @param {unknown} value - Current value to process.
 * @param {object} state - Internal traversal state.
 * @param {number} depth - Current recursion depth.
 * @returns {unknown} JSON-safe, redacted representation.
 */
function walk(value, state, depth) {
  if (value === null || value === undefined) {
    return value;
  }

  const type = typeof value;

  if (type === 'string') {
    return state.redactEnabled && state.redactStrings
      ? redactString(value, state)
      : value;
  }

  if (type === 'boolean' || type === 'number') {
    return value;
  }

  if (type === 'bigint') {
    return value.toString();
  }

  if (type === 'symbol') {
    return value.toString();
  }

  if (type === 'function') {
    return `[Function: ${value.name || 'anonymous'}]`;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }

  if (value instanceof RegExp) {
    return value.toString();
  }

  if (state.seen.has(value)) {
    return '[Circular]';
  }

  if (depth >= state.maxDepth) {
    return '[MaxDepth]';
  }

  state.seen.add(value);

  try {
    if (value instanceof Error) {
      return serializeError(value, state, depth);
    }

    if (Array.isArray(value)) {
      const result = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        result[i] = walk(value[i], state, depth + 1);
      }
      return result;
    }

    if (value instanceof Set) {
      const result = [];
      for (const item of value) {
        result.push(walk(item, state, depth + 1));
      }
      return result;
    }

    if (value instanceof Map) {
      /** @type {Record<string, unknown>} */
      const result = {};
      for (const [k, v] of value.entries()) {
        const keyStr = String(k);
        if (state.redactEnabled && isSensitiveKey(keyStr, state.matcher)) {
          result[keyStr] = state.replacement;
        } else {
          result[keyStr] = walk(v, state, depth + 1);
        }
      }
      return result;
    }

    if (ArrayBuffer.isView(value)) {
      return `[${value.constructor.name} byteLength=${value.byteLength}]`;
    }

    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value)) {
      const prop = value[key];
      if (prop === undefined) {
        continue;
      }
      if (state.redactEnabled && isSensitiveKey(key, state.matcher)) {
        out[key] = state.replacement;
      } else {
        out[key] = walk(prop, state, depth + 1);
      }
    }
    return out;
  } finally {
    state.seen.delete(value);
  }
}

/**
 * Deeply serializes and redacts any JavaScript value for safe structured logging.
 * Handles sensitive keys, inline secret patterns, Error instances, BigInt values,
 * Map/Set collections, and circular object graphs.
 *
 * @param {unknown} val - Value to serialize and redact.
 * @param {object} [opts={}] - Redaction and serialization options.
 * @param {readonly string[]} [opts.redactKeys] - Additional sensitive key names to redact.
 * @param {string} [opts.replacement='[REDACTED]'] - Replacement string for redacted values.
 * @param {boolean} [opts.includeStack=true] - Whether to include stack traces on Error objects.
 * @param {number} [opts.maxDepth=16] - Maximum object traversal depth.
 * @param {boolean} [opts.redactStrings=true] - Whether to scan string values for inline secrets.
 * @param {boolean} [opts.enabled=true] - Whether redaction is enabled (still ensures circular/BigInt/Error safety).
 * @param {readonly RegExp[]} [opts.patterns] - Additional custom regex patterns to redact in strings.
 * @returns {unknown} A JSON-serializable, redacted clone of the input value.
 */
export function redactValue(val, opts = {}) {
  const state = {
    matcher: buildKeyMatcher(opts.redactKeys),
    replacement: typeof opts.replacement === 'string' ? opts.replacement : DEFAULT_REPLACEMENT,
    includeStack: opts.includeStack !== false,
    maxDepth: typeof opts.maxDepth === 'number' && opts.maxDepth > 0 ? opts.maxDepth : 16,
    redactStrings: opts.redactStrings !== false,
    redactEnabled: opts.enabled !== false,
    patterns: opts.patterns,
    seen: new WeakSet(),
  };

  return walk(val, state, 0);
}
