# @djong/logger

Zero-dependency structured logger with automatic secret and PII redaction for Node.js 22+.

[Bahasa Indonesia](./README.id.md)

## Features

- **Zero dependencies**: Pure ESM built strictly on Node.js 22+ built-ins.
- **Automatic key redaction**: Deep, case-insensitive redaction for sensitive keys (`password`, `passwd`, `secret`, `token`, `authorization`, `cookie`, `set-cookie`, `apiKey`, `api_key`, `privateKey`, `private_key`, `access_token`, `refresh_token`, `creditCard`, `ssn`, plus custom `redactKeys`).
- **Inline secret scrubbing**: Automatically redacts `Bearer` tokens, 3-part JWTs (`eyJ...`), GitHub PATs (`ghp_...`, `github_pat_...`), AWS Access Keys (`AKIA...`), OpenAI keys (`sk-...`), and PEM private keys inside strings and log messages.
- **Log-injection protection**: Neutralizes CR/LF (`\r`, `\n`) and ASCII control characters in single-line log messages.
- **Safe serialization**: Handles `Error` instances (with `name`, `message`, `code`, `cause`, and configurable `stack`), `BigInt`, `Map`, `Set`, `Date`, `RegExp`, TypedArrays, and circular references (`"[Circular]"`).
- **Structured and pretty output**: NDJSON (`'json'`) for production log pipelines and single-line `'pretty'` output for local development.
- **Context propagation**: `.child(bindings)`, OpenTelemetry-compatible `.withTrace(traceId, spanId)`, and `.time(label)` duration timers.
- **Testability**: Pluggable transports and built-in `createMemoryTransport()` for zero-setup unit testing.

## Installation

```bash
npm install @djong/logger
```

Requires Node.js `>=22.0.0`.

## Quick Start

```js
import { createLogger } from '@djong/logger';

const logger = createLogger({
  service: 'orders-api',
  level: 'info',
  format: 'json',
});

logger.info('order created', {
  orderId: 'ord_9481',
  authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
});
// {"ts":"2026-01-15T12:00:00.000Z","level":"info","service":"orders-api","msg":"order created","orderId":"ord_9481","authorization":"[REDACTED]"}
```

## Child Loggers, OpenTelemetry Trace Context, and Timers

```js
const reqLogger = logger
  .child({ requestId: 'req_01' })
  .withTrace('4bf92f3577b34da6a3ce929d0e0e4736', '00f067aa0ba902b7');

const end = reqLogger.time('db.selectOrders', { table: 'orders' });
// ... execute query ...
end({ rowCount: 25 });
```

## Unit Testing with `createMemoryTransport`

```js
import { createLogger, createMemoryTransport } from '@djong/logger';

const transport = createMemoryTransport();
const logger = createLogger({ transport });

logger.warn('retrying request', { attempt: 2 });

console.log(transport.entries[0].attempt); // 2
console.log(transport.lines[0]);           // NDJSON string
transport.clear();
```

## API Reference

### `createLogger(options?)`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `level` | `'trace' \| 'debug' \| 'info' \| 'warn' \| 'error' \| 'fatal' \| 'silent' \| number` | `'info'` | Minimum severity level to emit. |
| `format` | `'json' \| 'pretty'` | `'json'` | Output format. |
| `service` | `string` | `undefined` | Service name included in every record. |
| `bindings` | `Record<string, unknown>` | `{}` | Initial contextual fields attached to every record. |
| `redact` | `boolean \| RedactOptions` | `true` | Enable/disable redaction or pass custom `redactKeys`, `replacement`, `patterns`, `maxDepth`, `includeStack`. |
| `includeStack` | `boolean` | `true` | Include `stack` when serializing `Error` instances. |
| `timestamp` | `() => string` | `() => new Date().toISOString()` | Custom timestamp generator. |
| `stream` | `{ write(chunk: string): unknown }` | `process.stdout` | Destination stream for levels below `error`. |
| `errorStream` | `{ write(chunk: string): unknown }` | `process.stderr` | Destination stream for `error` and `fatal` levels. |
| `transport` | `{ write(line, record) } \| ((line, record) => void)` | `undefined` | Custom transport overriding `stream` and `errorStream`. |

### `redactValue(val, opts?)`

Deeply clones, serializes, and redacts any value for JSON-safe output.

### `LOG_LEVELS`

`{ trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: Infinity }`

## License

MIT
