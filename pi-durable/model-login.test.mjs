import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./dist/cli.mjs', import.meta.url));

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'durable-login-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const authFile = join(cwd, 'auth.json');
  function login(action, fields = {}) {
    const child = spawnSync(process.execPath, [cli], {
      cwd, windowsHide: true, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, HOME: cwd, USERPROFILE: cwd, PI_CODING_AGENT_DIR: cwd, OPENAI_API_KEY: 'ambient-sentinel' },
      input: JSON.stringify({ command: 'model-login', action, authFile, managed: true, ...fields }) + '\n',
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.doesNotMatch(child.stdout + child.stderr, /sentinel|command-ran/);
    return JSON.parse(child.stdout);
  }
  return { cwd, authFile, login };
}

test('listing is offline metadata, including custom models and credentials orphaned by a model edit', async t => {
  const { cwd, authFile, login } = await fixture(t);
  await writeFile(join(cwd, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', models: [{ id: 'mechanical' }],
  } } }));
  const { providers } = login('list');
  assert.equal(existsSync(authFile), false);
  const openai = providers.find(provider => provider.id === 'openai');
  assert.equal(openai.apiKey, true);
  assert.equal(openai.credential, null);
  assert.equal(providers.find(provider => provider.id === 'openai-codex').apiKey, false);
  assert.deepEqual(providers.find(provider => provider.id === 'fixture').models, ['mechanical']);
  await writeFile(authFile, JSON.stringify({
    orphan: { type: 'oauth', access: 'access-sentinel', refresh: 'refresh-sentinel', expires: 1 },
    openai: { type: 'api_key', key: '!echo sentinel > command-ran' },
  }));
  const stored = login('list', { managed: false }).providers;
  assert.equal(stored.find(provider => provider.id === 'orphan').credential, 'oauth');
  assert.equal(stored.find(provider => provider.id === 'openai').credential, 'api_key');
  assert.equal(existsSync(join(cwd, 'command-ran')), false);
});

test('managed keys cannot be Pi commands or templates, and borrowed credentials cannot be changed', async t => {
  const { authFile, login } = await fixture(t);
  const provider = 'openai';
  for (const key of ['!echo sentinel', '$OPENAI_API_KEY', 'prefix-${OPENAI_API_KEY}', ' \n ']) {
    assert.deepEqual(login('key', { provider, key }), { status: 'error', code: 'invalid-key' });
  }
  assert.equal(existsSync(authFile), false);
  const original = JSON.stringify({ openai: { type: 'api_key', key: 'original-sentinel' } });
  await writeFile(authFile, original);
  for (const action of ['logout', 'key', 'codex']) {
    assert.deepEqual(login(action, { provider, key: 'replacement-sentinel', managed: false }),
      { status: 'error', code: 'auth-invalid' });
  }
  assert.equal(await readFile(authFile, 'utf8'), original);
});

test('saving Cloudflare routing IDs preserves other credentials and logout removes only that provider', async t => {
  const { authFile, login } = await fixture(t);
  const provider = 'cloudflare-ai-gateway';
  const key = 'gateway-sentinel';
  const codex = { type: 'oauth', access: 'access-sentinel', refresh: 'refresh-sentinel', expires: 1 };
  await writeFile(authFile, JSON.stringify({ 'openai-codex': codex }));
  assert.deepEqual(login('key', { provider, key, accountId: 'account', gatewayId: null }),
    { status: 'error', code: 'invalid-key' });
  assert.deepEqual(login('key', { provider, key, accountId: 'account', gatewayId: 'gateway' }), { status: 'done' });
  assert.deepEqual(JSON.parse(await readFile(authFile, 'utf8')), {
    'openai-codex': codex,
    [provider]: { type: 'api_key', key, env: { CLOUDFLARE_ACCOUNT_ID: 'account', CLOUDFLARE_GATEWAY_ID: 'gateway' } },
  });
  assert.deepEqual(login('logout', { provider }), { status: 'done' });
  assert.deepEqual(JSON.parse(await readFile(authFile, 'utf8')), { 'openai-codex': codex });
});

test('a complete Codex redirect saves only the selected subscription and keeps tokens out of replies', async t => {
  const { cwd, authFile } = await fixture(t);
  const existing = { deepseek: { type: 'api_key', key: 'other-sentinel' } };
  await writeFile(authFile, JSON.stringify(existing));
  const payload = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'owned-account' } })).toString('base64url');
  const token = `header.${payload}.signature`;
  // Replace only the external token endpoint. The bundled SDK generates and consumes the actual authorization flow.
  const endpoint = `globalThis.fetch = async (url, options) => {
    if (url !== 'https://auth.openai.com/oauth/token' || options.method !== 'POST' ||
        options.body.get('code') !== 'owned-code' || !options.body.get('code_verifier')) throw new Error('Unexpected exchange');
    return Response.json({access_token: '${token}', refresh_token: 'refresh-sentinel', expires_in: 3600});
  };`;
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(endpoint), cli], {
    cwd, windowsHide: true, timeout: 10000, env: { ...process.env, HOME: cwd, USERPROFILE: cwd, PI_CODING_AGENT_DIR: cwd },
  });
  const exit = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    child.stdin.write(JSON.stringify({ command: 'model-login', action: 'codex', managed: true, authFile }) + '\n');
    const pending = JSON.parse((await lines.next()).value);
    assert.equal(pending.status, 'pending');
    const query = new URL(pending.url).searchParams;
    const redirect = new URL(query.get('redirect_uri'));
    redirect.searchParams.set('state', query.get('state'));
    redirect.searchParams.set('code', 'owned-code');
    child.stdin.write(JSON.stringify({ action: 'callback', url: redirect.href }) + '\n');
    assert.deepEqual(JSON.parse((await lines.next()).value), { status: 'done' });
    assert.equal((await exit)[0], 0);
    const stored = JSON.parse(await readFile(authFile, 'utf8'));
    const { expires, ...credential } = stored['openai-codex'];
    assert.ok(expires > Date.now());
    assert.deepEqual(credential, { type: 'oauth', access: token, refresh: 'refresh-sentinel', accountId: 'owned-account' });
    assert.deepEqual(stored.deepseek, existing.deepseek);
  } finally {
    if (child.exitCode === null) child.kill();
    await exit;
  }
});

test('saving a key never overwrites a corrupt credential document or returns its contents', async t => {
  const { authFile, login } = await fixture(t);
  const original = '{"openai":"broken-sentinel';
  await writeFile(authFile, original);
  assert.deepEqual(login('key', { provider: 'openai', key: 'new-sentinel' }), { status: 'error', code: 'auth-invalid' });
  assert.equal(await readFile(authFile, 'utf8'), original);
});
