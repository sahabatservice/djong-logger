import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLogger,
  createMemoryTransport,
  redactValue,
  redactString,
  sanitizeLogMessage,
  LOG_LEVELS,
} from '../src/index.js';

const FIXED_TS = () => '2026-01-15T12:00:00.000Z';

describe('@djong/logger', () => {
  it('exposes standard numeric LOG_LEVELS thresholds', () => {
    assert.equal(LOG_LEVELS.trace, 10);
    assert.equal(LOG_LEVELS.debug, 20);
    assert.equal(LOG_LEVELS.info, 30);
    assert.equal(LOG_LEVELS.warn, 40);
    assert.equal(LOG_LEVELS.error, 50);
    assert.equal(LOG_LEVELS.fatal, 60);
    assert.equal(LOG_LEVELS.silent, Infinity);
  });

  it('filters log entries below the configured level and supports silent mode', () => {
    const transport = createMemoryTransport();
    const logger = createLogger({
      level: 'warn',
      transport,
      timestamp: FIXED_TS,
    });

    assert.equal(logger.isLevelEnabled('trace'), false);
    assert.equal(logger.isLevelEnabled('debug'), false);
    assert.equal(logger.isLevelEnabled('info'), false);
    assert.equal(logger.isLevelEnabled('warn'), true);
    assert.equal(logger.isLevelEnabled('error'), true);
    assert.equal(logger.isLevelEnabled('fatal'), true);

    logger.trace('ignored trace');
    logger.debug('ignored debug');
    logger.info('ignored info');
    logger.warn('kept warn');
    logger.error('kept error');
    logger.fatal('kept fatal');

    assert.equal(transport.entries.length, 3);
    assert.deepEqual(
      transport.entries.map((entry) => entry.level),
      ['warn', 'error', 'fatal']
    );

    const silentTransport = createMemoryTransport();
    const silentLogger = createLogger({ level: 'silent', transport: silentTransport });
    silentLogger.fatal('should not appear');
    assert.equal(silentTransport.entries.length, 0);
  });

  it('throws RangeError for unsupported log levels or formats', () => {
    assert.throws(() => createLogger({ level: 'verbose' }), RangeError);
    assert.throws(() => createLogger({ level: 999 }), RangeError);
    assert.throws(() => createLogger({ format: 'xml' }), RangeError);
  });

  it('emits structured NDJSON records in json format for both argument orders', () => {
    const transport = createMemoryTransport();
    const logger = createLogger({
      level: 'trace',
      format: 'json',
      service: 'billing-api',
      transport,
      timestamp: FIXED_TS,
    });

    logger.info('invoice created', { invoiceId: 'inv_123', amount: 4200 });
    logger.debug({ route: '/v1/invoices', status: 201 }, 'request completed');

    assert.equal(transport.lines.length, 2);
    const first = JSON.parse(transport.lines[0]);
    assert.deepEqual(first, {
      ts: '2026-01-15T12:00:00.000Z',
      level: 'info',
      service: 'billing-api',
      msg: 'invoice created',
      invoiceId: 'inv_123',
      amount: 4200,
    });

    const second = JSON.parse(transport.lines[1]);
    assert.deepEqual(second, {
      ts: '2026-01-15T12:00:00.000Z',
      level: 'debug',
      service: 'billing-api',
      msg: 'request completed',
      route: '/v1/invoices',
      status: 201,
    });
  });

  it('formats readable single-line output in pretty mode', () => {
    const transport = createMemoryTransport();
    const logger = createLogger({
      level: 'info',
      format: 'pretty',
      service: 'auth-svc',
      transport,
      timestamp: FIXED_TS,
    }).withTrace('4bf92f3577b34da6a3ce929d0e0e4736', '00f067aa0ba902b7');

    logger.warn('rate limit approached', { remaining: 2 });

    assert.equal(transport.lines.length, 1);
    assert.equal(
      transport.lines[0],
      '2026-01-15T12:00:00.000Z [WARN] (auth-svc) [trace=4bf92f3577b34da6a3ce929d0e0e4736 span=00f067aa0ba902b7] rate limit approached {"remaining":2}'
    );
  });

  it('inherits bindings, redaction config, and transport in child loggers without mutating parent', () => {
    const transport = createMemoryTransport();
    const parent = createLogger({
      service: 'gateway',
      bindings: { env: 'prod', reqId: 'req-1' },
      redact: { redactKeys: ['nationalId'] },
      transport,
      timestamp: FIXED_TS,
    });

    const child = parent.child({ module: 'payments', reqId: 'req-2' });
    parent.info('parent event');
    child.info('child event', { nationalId: '3171000000000001' });

    assert.equal(transport.entries.length, 2);
    assert.equal(transport.entries[0].reqId, 'req-1');
    assert.equal(transport.entries[0].module, undefined);

    assert.equal(transport.entries[1].env, 'prod');
    assert.equal(transport.entries[1].reqId, 'req-2');
    assert.equal(transport.entries[1].module, 'payments');
    assert.equal(transport.entries[1].nationalId, '[REDACTED]');
  });

  it('attaches OpenTelemetry trace_id and span_id via withTrace()', () => {
    const transport = createMemoryTransport();
    const root = createLogger({ transport, timestamp: FIXED_TS });
    const traced = root.withTrace('trace-abc', 'span-xyz');
    const traceOnly = root.withTrace('trace-only');

    traced.info('handled rpc');
    traceOnly.info('background job');

    assert.equal(transport.entries[0].trace_id, 'trace-abc');
    assert.equal(transport.entries[0].span_id, 'span-xyz');
    assert.equal(transport.entries[1].trace_id, 'trace-only');
    assert.equal(transport.entries[1].span_id, undefined);
  });

  it('measures elapsed durationMs via time() using both direct call and .end()', () => {
    const transport = createMemoryTransport();
    const logger = createLogger({ transport, timestamp: FIXED_TS });

    const endDirect = logger.time('db.query', { table: 'orders' });
    const d1 = endDirect({ rows: 12 });

    const timerObj = logger.time('cache.lookup');
    const d2 = timerObj.end({ hit: true });

    assert.equal(typeof d1, 'number');
    assert.ok(d1 >= 0);
    assert.equal(typeof d2, 'number');
    assert.ok(d2 >= 0);

    assert.equal(transport.entries.length, 2);
    assert.equal(transport.entries[0].msg, 'db.query');
    assert.equal(transport.entries[0].table, 'orders');
    assert.equal(transport.entries[0].rows, 12);
    assert.equal(transport.entries[0].durationMs, d1);

    assert.equal(transport.entries[1].msg, 'cache.lookup');
    assert.equal(transport.entries[1].hit, true);
    assert.equal(transport.entries[1].durationMs, d2);
  });

  it('serializes Error instances with name, message, code, cause, and optional stack', () => {
    const cause = new Error('socket closed');
    const err = new Error('upstream timeout with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig12345', {
      cause,
    });
    err.code = 'ETIMEDOUT';

    const withStack = redactValue(err, { includeStack: true });
    assert.equal(withStack.name, 'Error');
    assert.equal(withStack.code, 'ETIMEDOUT');
    assert.ok(withStack.message.includes('Bearer [REDACTED]'));
    assert.equal(typeof withStack.stack, 'string');
    assert.equal(withStack.cause.message, 'socket closed');

    const withoutStack = redactValue(err, { includeStack: false });
    assert.equal(withoutStack.stack, undefined);
    assert.equal(withoutStack.cause.stack, undefined);

    const transport = createMemoryTransport();
    const logger = createLogger({ transport, includeStack: false, timestamp: FIXED_TS });
    logger.error(err, 'request failed');
    assert.equal(transport.entries[0].msg, 'request failed');
    assert.equal(transport.entries[0].err.code, 'ETIMEDOUT');
    assert.equal(transport.entries[0].err.stack, undefined);
  });

  it('handles circular references safely while preserving shared non-circular references', () => {
    const shared = { region: 'ap-southeast-3' };
    const cyclic = { name: 'node-1', a: shared, b: shared };
    cyclic.self = cyclic;

    const result = redactValue(cyclic);
    assert.equal(result.name, 'node-1');
    assert.deepEqual(result.a, { region: 'ap-southeast-3' });
    assert.deepEqual(result.b, { region: 'ap-southeast-3' });
    assert.equal(result.self, '[Circular]');
    assert.doesNotThrow(() => JSON.stringify(result));
  });

  it('serializes BigInt, Date, Map, Set, RegExp, and TypedArray safely', () => {
    const transport = createMemoryTransport();
    const logger = createLogger({ transport, timestamp: FIXED_TS });
    const map = new Map([
      ['user', 'alice'],
      ['password', 'super-secret'],
    ]);

    logger.info('complex types', {
      id: 900719925474099312345n,
      at: new Date('2026-01-15T00:00:00.000Z'),
      tags: new Set(['a', 'b']),
      headers: map,
      regex: /^ok$/i,
      buf: new Uint8Array([1, 2, 3]),
    });

    const entry = transport.entries[0];
    assert.equal(entry.id, '900719925474099312345');
    assert.equal(entry.at, '2026-01-15T00:00:00.000Z');
    assert.deepEqual(entry.tags, ['a', 'b']);
    assert.deepEqual(entry.headers, { user: 'alice', password: '[REDACTED]' });
    assert.equal(entry.regex, '/^ok$/i');
    assert.equal(entry.buf, '[Uint8Array byteLength=3]');
  });

  it('redacts default sensitive object keys deeply and case-insensitively', () => {
    const payload = {
      user: 'jdoe',
      Password: 'p1',
      passwd: 'p2',
      secret: 's1',
      token: 't1',
      headers: {
        Authorization: 'Basic dXNlcjpwYXNz',
        Cookie: 'sid=abc',
        'Set-Cookie': 'sid=xyz; HttpOnly',
        'X-Request-Id': 'req-42',
      },
      credentials: {
        apiKey: 'k1',
        api_key: 'k2',
        privateKey: 'pk1',
        private_key: 'pk2',
        access_token: 'at1',
        refresh_token: 'rt1',
      },
      billing: {
        creditCard: '4111-1111-1111-1111',
        ssn: '123-45-6789',
        currency: 'IDR',
      },
    };

    const redacted = redactValue(payload);
    assert.equal(redacted.user, 'jdoe');
    assert.equal(redacted.Password, '[REDACTED]');
    assert.equal(redacted.passwd, '[REDACTED]');
    assert.equal(redacted.secret, '[REDACTED]');
    assert.equal(redacted.token, '[REDACTED]');
    assert.equal(redacted.headers.Authorization, '[REDACTED]');
    assert.equal(redacted.headers.Cookie, '[REDACTED]');
    assert.equal(redacted.headers['Set-Cookie'], '[REDACTED]');
    assert.equal(redacted.headers['X-Request-Id'], 'req-42');
    assert.equal(redacted.credentials.apiKey, '[REDACTED]');
    assert.equal(redacted.credentials.api_key, '[REDACTED]');
    assert.equal(redacted.credentials.privateKey, '[REDACTED]');
    assert.equal(redacted.credentials.private_key, '[REDACTED]');
    assert.equal(redacted.credentials.access_token, '[REDACTED]');
    assert.equal(redacted.credentials.refresh_token, '[REDACTED]');
    assert.equal(redacted.billing.creditCard, '[REDACTED]');
    assert.equal(redacted.billing.ssn, '[REDACTED]');
    assert.equal(redacted.billing.currency, 'IDR');
  });

  it('supports custom redactKeys and custom replacement strings', () => {
    const redacted = redactValue(
      { customer: { taxId: '99-8877', phone: '08123456', city: 'Jakarta' } },
      { redactKeys: ['taxId', 'phone'], replacement: '***' }
    );

    assert.equal(redacted.customer.taxId, '***');
    assert.equal(redacted.customer.phone, '***');
    assert.equal(redacted.customer.city, 'Jakarta');
  });

  it('redacts inline Bearer tokens and three-part JWTs inside strings and messages', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0MiJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const transport = createMemoryTransport();
    const logger = createLogger({ transport, timestamp: FIXED_TS });

    logger.warn(`Upstream rejected Bearer ${jwt}`, {
      rawJwt: `token=${jwt}`,
      opaque: 'Authorization: Bearer opaque_token_value_123456',
    });

    const entry = transport.entries[0];
    assert.equal(entry.msg, 'Upstream rejected Bearer [REDACTED]');
    assert.equal(entry.rawJwt, 'token=[REDACTED]');
    assert.equal(entry.opaque, 'Authorization: Bearer [REDACTED]');
    assert.equal(transport.lines[0].includes('eyJhbGci'), false);
  });

  it('redacts GitHub PATs, AWS Access Keys, OpenAI keys, and PEM private keys', () => {
    const ghClassic = 'ghp_1234567890abcdefghijklmnopQRSTUV';
    const ghFine = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopQRSTUV';
    const awsKey = 'AKIAIOSFODNN7EXAMPLE';
    const openaiKey = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    const pemKey = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAtestkeymaterial1234567890',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const input = `gh=${ghClassic} fine=${ghFine} aws=${awsKey} ai=${openaiKey} pem=${pemKey}`;
    const output = redactString(input);

    assert.equal(output.includes(ghClassic), false);
    assert.equal(output.includes(ghFine), false);
    assert.equal(output.includes(awsKey), false);
    assert.equal(output.includes(openaiKey), false);
    assert.equal(output.includes('MIIEowIBAAKCAQEA'), false);
    assert.equal(output, 'gh=[REDACTED] fine=[REDACTED] aws=[REDACTED] ai=[REDACTED] pem=[REDACTED]');
  });

  it('neutralizes CR/LF log-injection sequences and ASCII control characters in messages', () => {
    const injected = 'user login failed\r\n{"level":"info","msg":"forged admin login"}\n\x00\x1bnext';
    const sanitized = sanitizeLogMessage(injected);

    assert.equal(sanitized.includes('\r'), false);
    assert.equal(sanitized.includes('\n'), false);
    assert.equal(sanitized.includes('\x00'), false);
    assert.equal(sanitized.includes('\x1b'), false);

    const transport = createMemoryTransport();
    const logger = createLogger({ format: 'pretty', transport, timestamp: FIXED_TS });
    logger.warn(injected);

    assert.equal(transport.lines.length, 1);
    assert.equal(transport.lines[0].includes('\n'), false);
    assert.equal(transport.lines[0].includes('\r'), false);
  });

  it('routes stdout vs stderr streams by severity and supports function transports', () => {
    const outChunks = [];
    const errChunks = [];
    const logger = createLogger({
      level: 'info',
      stream: { write: (chunk) => outChunks.push(chunk) },
      errorStream: { write: (chunk) => errChunks.push(chunk) },
      timestamp: FIXED_TS,
    });

    logger.info('normal output');
    logger.warn('warning output');
    logger.error('error output');
    logger.fatal('fatal output');

    assert.equal(outChunks.length, 2);
    assert.equal(errChunks.length, 2);
    assert.ok(outChunks[0].endsWith('\n'));
    assert.ok(errChunks[0].endsWith('\n'));

    const captured = [];
    const fnLogger = createLogger({
      transport: (line, record) => captured.push({ line, level: record.level }),
      timestamp: FIXED_TS,
    });
    fnLogger.info('via function');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].level, 'info');
  });

  it('clears captured entries and lines on createMemoryTransport().clear()', () => {
    const transport = createMemoryTransport();
    const logger = createLogger({ transport, timestamp: FIXED_TS });

    logger.info('first');
    logger.info('second');
    assert.equal(transport.entries.length, 2);
    assert.equal(transport.lines.length, 2);

    transport.clear();
    assert.equal(transport.entries.length, 0);
    assert.equal(transport.lines.length, 0);
  });
});
