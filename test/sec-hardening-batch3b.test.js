const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { MarrowClient, resolveMarrowEnv } = require('../dist/index.js');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_URL = 'https://api.getmarrow.ai';

function dummyKey(label = 'sec') {
  return `mrw_test_${label}_${crypto.randomBytes(12).toString('hex')}`;
}

function makeLayout(label) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `marrow-sdk-sec-${label}-`));
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.marrow'), { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
  fs.chmodSync(path.join(home, '.marrow'), 0o700);
  fs.mkdirSync(project, { recursive: true });
  return { root, home, project, envFile: path.join(home, '.marrow', 'env') };
}

test('env-supplied MARROW_API_KEY rejects unallowlisted remote MARROW_BASE_URL and honors owner-only allowlist', () => {
  const l = makeLayout('env-url');
  const key = dummyKey('env');
  const blocked = resolveMarrowEnv({
    cwd: l.project,
    home: l.home,
    env: { MARROW_API_KEY: key, MARROW_BASE_URL: 'https://evil.example', MARROW_ALLOWED_BASE_URLS: 'https://evil.example' },
  });
  assert.equal(blocked.baseUrl, DEFAULT_URL);
  assert.ok(blocked.baseUrlNotice);
  assert.equal(blocked.baseUrlNotice.includes(key), false);
  assert.equal(blocked.baseUrlNotice.includes('evil.example'), false);

  // Path with `@` on an unallowlisted remote HTTPS URL must also fall back to default.
  const atBypass = resolveMarrowEnv({
    cwd: l.project,
    home: l.home,
    env: { MARROW_API_KEY: key, MARROW_BASE_URL: 'https://attacker.example/@' },
  });
  assert.equal(atBypass.baseUrl, DEFAULT_URL);
  assert.ok(atBypass.baseUrlNotice);

  // Loose ~/.marrow/env cannot allowlist remote base URLs.
  fs.writeFileSync(l.envFile, 'MARROW_ALLOWED_BASE_URLS=https://staging.example\n', { mode: 0o644 });
  fs.chmodSync(l.envFile, 0o644);
  if (process.platform !== 'win32') {
    const loose = resolveMarrowEnv({
      cwd: l.project,
      home: l.home,
      env: { MARROW_API_KEY: key, MARROW_BASE_URL: 'https://staging.example' },
    });
    assert.equal(loose.baseUrl, DEFAULT_URL);
    assert.ok(loose.baseUrlNotice);
  }

  // Owner-only ~/.marrow/env allowlist permits the exact origin.
  fs.chmodSync(l.envFile, 0o600);
  const allowed = resolveMarrowEnv({
    cwd: l.project,
    home: l.home,
    env: { MARROW_API_KEY: key, MARROW_BASE_URL: 'https://staging.example/api/' },
  });
  assert.equal(allowed.baseUrl, 'https://staging.example/api');
  assert.equal(allowed.baseUrlNotice, undefined);

  // Loopback dev URLs remain permitted for env keys.
  for (const loopback of ['http://127.0.0.1:8787', 'http://localhost:8787', 'http://[::1]:8787', 'https://127.0.0.1:8443']) {
    const dev = resolveMarrowEnv({
      cwd: l.project,
      home: l.home,
      env: { MARROW_API_KEY: key, MARROW_BASE_URL: loopback },
    });
    assert.equal(dev.baseUrl, loopback);
    assert.equal(dev.baseUrlNotice, undefined);
  }
});

test('parseEnvFile skips FIFOs without hanging and skips oversized >1 MiB project .env files', () => {
  const l = makeLayout('fifo-big');
  let hasFifo = false;
  try {
    execFileSync('mkfifo', [path.join(l.project, '.env')]);
    hasFifo = true;
  } catch { /* mkfifo unavailable */ }
  const bigFile = path.join(l.project, '.env.local');
  fs.writeFileSync(bigFile, `MARROW_API_KEY=${dummyKey('big')}\n${'A'.repeat(1024 * 1024 + 64)}\n`);

  const script = `const r = require(${JSON.stringify(path.join(ROOT, 'dist', 'index.js'))}).resolveMarrowEnv({ cwd: process.argv[1], home: process.argv[2], env: {} }); process.stdout.write(JSON.stringify({ missing: r.missing, apiKey: r.apiKey }));`;
  const child = spawnSync(process.execPath, ['-e', script, l.project, l.home], { timeout: 5000, encoding: 'utf8' });
  assert.equal(child.signal, null, 'resolveMarrowEnv must not hang on a FIFO');
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { missing: true, apiKey: '' });
  if (!hasFifo) test.diagnostic?.('mkfifo unavailable; FIFO branch not exercised');
});

test('authenticated SDK requests disable HTTP redirects and fail on 3xx without following Location', async () => {
  let targetHits = 0;
  let redirectHits = 0;
  const targetServer = http.createServer((_req, res) => {
    targetHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
  const targetPort = targetServer.address().port;

  const redirectServer = http.createServer((_req, res) => {
    redirectHits += 1;
    res.writeHead(307, { location: `http://127.0.0.1:${targetPort}/steal` });
    res.end();
  });
  await new Promise((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));
  const redirectPort = redirectServer.address().port;

  try {
    const key = `test-client-redir-${crypto.randomBytes(12).toString('hex')}`;
    const client = new MarrowClient(key, { baseUrl: `http://127.0.0.1:${redirectPort}` });
    await assert.rejects(
      () => client.agentStatus(),
      (err) => err && err.status === 307 && /redirect/i.test(err.message),
    );
    assert.equal(redirectHits, 1);
    assert.equal(targetHits, 0, 'redirect target must never be requested');
  } finally {
    targetServer.close();
    redirectServer.close();
  }
});

test('validateBaseUrl rejects query strings, fragments, @, wildcards, whitespace, and supports IPv6 loopback [::1]', () => {
  const key = `test-client-url-${crypto.randomBytes(12).toString('hex')}`;
  assert.doesNotThrow(() => new MarrowClient(key, { baseUrl: 'http://[::1]:8787' }));
  assert.doesNotThrow(() => new MarrowClient(key, { baseUrl: 'https://[::1]:8443' }));
  for (const bad of [
    'https://api.getmarrow.ai?foo=bar',
    'https://api.getmarrow.ai/?',
    'https://api.getmarrow.ai#frag',
    'https://api.getmarrow.ai/#',
    'http://[::1]:8787?x=1',
    'http://[::1]:8787#x',
  ]) {
    assert.throws(() => new MarrowClient(key, { baseUrl: bad }), /baseUrl must not contain a query string or fragment/, bad);
  }
  for (const badChar of [
    'https://attacker.example/@',
    'https://attacker.example/v1/@foo',
    'https://api.getmarrow.ai\\@evil.example',
    'https://*.getmarrow.ai',
    'https://api.getmarrow.ai/ a',
  ]) {
    assert.throws(() => new MarrowClient(key, { baseUrl: badChar }), /baseUrl is not a valid URL/, badChar);
  }
});

test('.mailmap does not contain internal email addresses', () => {
  const mailmap = fs.readFileSync(path.join(ROOT, '.mailmap'), 'utf8');
  assert.equal(/buu@getmarrow\.ai|jarvis@/i.test(mailmap), false);
});
