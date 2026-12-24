# @djong/logger

Structured logger tanpa dependensi eksternal dengan redaksi secret dan PII otomatis untuk Node.js 22+.

[English](./README.md)

## Fitur

- **Tanpa dependensi**: Pure ESM yang hanya menggunakan modul bawaan Node.js 22+.
- **Redaksi kunci sensitif otomatis**: Redaksi rekursif dan case-insensitive untuk kunci sensitif (`password`, `passwd`, `secret`, `token`, `authorization`, `cookie`, `set-cookie`, `apiKey`, `api_key`, `privateKey`, `private_key`, `access_token`, `refresh_token`, `creditCard`, `ssn`, serta `redactKeys` kustom).
- **Redaksi pola secret dalam string**: Secara otomatis menyamarkan token `Bearer`, JWT 3 bagian (`eyJ...`), GitHub PAT (`ghp_...`, `github_pat_...`), AWS Access Key (`AKIA...`), kunci OpenAI (`sk-...`), dan PEM private key di dalam string maupun pesan log.
- **Proteksi log-injection**: Menetralkan karakter CR/LF (`\r`, `\n`) dan karakter kontrol ASCII pada pesan log satu baris.
- **Serialisasi aman**: Menangani `Error` (`name`, `message`, `code`, `cause`, dan `stack` opsional), `BigInt`, `Map`, `Set`, `Date`, `RegExp`, TypedArray, serta referensi sirkular (`"[Circular]"`).
- **Format terstruktur dan ringkas**: NDJSON (`'json'`) untuk produksi dan `'pretty'` satu baris untuk pengembangan lokal.
- **Propagasi konteks**: `.child(bindings)`, helper OpenTelemetry `.withTrace(traceId, spanId)`, dan timer `.time(label)`.
- **Mudah diuji**: Mendukung transport pluggable serta `createMemoryTransport()` bawaan untuk unit test tanpa konfigurasi tambahan.

## Instalasi

```bash
npm install @djong/logger
```

Membutuhkan Node.js `>=22.0.0`.

## Penggunaan Cepat

```js
import { createLogger } from '@djong/logger';

const logger = createLogger({
  service: 'orders-api',
  level: 'info',
  format: 'json',
});

logger.info('order dibuat', {
  orderId: 'ord_9481',
  authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
});
```

## Child Logger, Konteks Trace OpenTelemetry, dan Timer

```js
const reqLogger = logger
  .child({ requestId: 'req_01' })
  .withTrace('4bf92f3577b34da6a3ce929d0e0e4736', '00f067aa0ba902b7');

const end = reqLogger.time('db.selectOrders', { table: 'orders' });
// ... jalankan query ...
end({ rowCount: 25 });
```

## Unit Testing dengan `createMemoryTransport`

```js
import { createLogger, createMemoryTransport } from '@djong/logger';

const transport = createMemoryTransport();
const logger = createLogger({ transport });

logger.warn('mengulang permintaan', { attempt: 2 });

console.log(transport.entries[0].attempt); // 2
console.log(transport.lines[0]);           // string NDJSON
transport.clear();
```

## Referensi API

### `createLogger(options?)`

| Opsi | Tipe | Default | Deskripsi |
| --- | --- | --- | --- |
| `level` | `'trace' \| 'debug' \| 'info' \| 'warn' \| 'error' \| 'fatal' \| 'silent' \| number` | `'info'` | Ambang level minimum yang dicatat. |
| `format` | `'json' \| 'pretty'` | `'json'` | Format keluaran log. |
| `service` | `string` | `undefined` | Nama layanan yang disertakan di setiap entri. |
| `bindings` | `Record<string, unknown>` | `{}` | Field konteks awal untuk setiap entri. |
| `redact` | `boolean \| RedactOptions` | `true` | Mengaktifkan/menonaktifkan redaksi atau menyetel `redactKeys`, `replacement`, `patterns`, `maxDepth`, `includeStack`. |
| `includeStack` | `boolean` | `true` | Menyertakan `stack` saat serialisasi `Error`. |
| `timestamp` | `() => string` | `() => new Date().toISOString()` | Generator timestamp kustom. |
| `stream` | `{ write(chunk: string): unknown }` | `process.stdout` | Stream keluaran untuk level di bawah `error`. |
| `errorStream` | `{ write(chunk: string): unknown }` | `process.stderr` | Stream keluaran untuk level `error` dan `fatal`. |
| `transport` | `{ write(line, record) } \| ((line, record) => void)` | `undefined` | Transport kustom yang menggantikan `stream` dan `errorStream`. |

### `redactValue(val, opts?)`

Menyalin, menserialisasi, dan meredaksi nilai secara rekursif agar aman untuk JSON.

### `LOG_LEVELS`

`{ trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: Infinity }`

## Lisensi

MIT
