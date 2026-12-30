import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import { isVirtualModel } from '#pi-core/virtual-models.js';
import { CredentialError, credentialStore, literalKey, modelRuntime } from './model-auth.mjs';

const CODEX = 'openai-codex';
const CALLBACK = 'http://localhost:1455/auth/callback?';

async function providers(models, credentials) {
  const stored = new Map((await credentials.list()).map(({ providerId, type }) => [providerId, type]));
  const result = [];
  for (const { id, name, auth } of models.getProviders()) {
    const apiKey = id !== CODEX && Boolean(auth.apiKey?.login);
    if (!apiKey && id !== CODEX && !stored.has(id)) continue;
    result.push({ id, name, apiKey, credential: stored.get(id) ?? null,
      models: models.getModels(id).filter(model => !isVirtualModel(model)).map(model => model.id) });
    stored.delete(id);
  }
  for (const [id, credential] of stored) result.push({ id, name: id, apiKey: false, credential, models: [] });
  return result;
}

function apiKeyLogin(provider, request) {
  if (provider?.id === CODEX || !provider?.auth.apiKey?.login) throw new CredentialError('unknown-provider');
  const key = literalKey(request.key);
  const routing = [request.accountId, request.gatewayId];
  return provider.auth.apiKey.login({
    signal: new AbortController().signal,
    async prompt(prompt) {
      if (prompt.type === 'secret') return key;
      if (prompt.type === 'select') {
        const method = prompt.options.find(({ id }) => id === 'api-key' || id === 'bearer-token');
        if (method) return method.id;
      }
      // Cloudflare asks for its account ID, then (for AI Gateway) the gateway ID.
      if (prompt.type === 'text' && ['cloudflare-workers-ai', 'cloudflare-ai-gateway'].includes(provider.id)) {
        const id = routing.shift();
        if (typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)) return id;
      }
      throw new CredentialError('invalid-key');
    },
  });
}

function validCallback(url, state) {
  if (!state || typeof url !== 'string' || !url.startsWith(CALLBACK) || /[\s#\\]/.test(url)) return false;
  const params = new URL(url).searchParams;
  return !params.has('error') && params.getAll('state').length === 1 && params.get('state') === state
    && params.getAll('code').length === 1 && Boolean(params.get('code').trim());
}

async function codexLogin(credentials, input, send) {
  // A parent process can inherit Pi's SSH callback setting. This UI is local only.
  process.env.PI_OAUTH_CALLBACK_HOST = '127.0.0.1';
  const controller = new AbortController();
  const { signal } = controller;
  const manual = Promise.withResolvers();
  function abort(code) {
    controller.abort(new CredentialError(code));
    manual.resolve('');
  }
  async function receive(url) {
    const state = new URL(url).searchParams.get('state');
    await send({ status: 'pending', url });
    // Continue watching for cancellation through the exchange and the file-lock wait.
    for await (const line of input) {
      const command = JSON.parse(line);
      if (command.action === 'cancel') return abort('cancelled');
      if (command.action !== 'callback' || !validCallback(command.url, state)) return abort('invalid-callback');
      manual.resolve(command.url);
    }
    abort('cancelled');
  }
  try {
    const credential = await openaiCodexProvider().auth.oauth.login({
      signal,
      async prompt(prompt) {
        if (prompt.type === 'select') return 'browser';
        if (prompt.type === 'manual_code') return manual.promise;
        throw new CredentialError('login-failed');
      },
      notify(event) {
        if (event.type === 'auth_url') void receive(event.url).catch(() => abort('invalid-callback'));
      },
    });
    signal.throwIfAborted();
    await credentials.save(CODEX, credential, { signal });
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    manual.resolve('');
  }
}

async function testModel(models, request) {
  if (!models.getProvider(request.provider)) throw new CredentialError('unknown-provider');
  const model = models.getPhysicalModel(request.provider, request.model);
  if (models.getError() || !model) throw new CredentialError('unknown-model');
  try {
    const reply = await models.completeSimple(model, {
      messages: [{ role: 'user', content: 'Reply OK.', timestamp: Date.now() }],
    }, { maxTokens: 16, maxRetries: 0 });
    if (reply.stopReason !== 'stop' && reply.stopReason !== 'length') throw new CredentialError('test-failed');
  } finally {
    await models.settleCredentialWrites();
  }
}

export async function modelLogin(request, input, send) {
  const { authFile, managed, action, provider } = request;
  let failure = 'auth-file';
  try {
    if (typeof authFile !== 'string' || !authFile.trim()) throw new CredentialError('auth-file');
    if (managed !== true && action !== 'list' && action !== 'test') throw new CredentialError('auth-invalid');
    const credentials = credentialStore(request);
    if (action === 'codex') {
      failure = 'login-failed';
      await codexLogin(credentials, input, send);
    } else {
      const models = await modelRuntime(authFile, credentials);
      if (action === 'list') return { status: 'done', providers: await providers(models, credentials) };
      if (action === 'key') {
        const credential = await apiKeyLogin(models.getProvider(provider), request);
        await credentials.save(provider, credential);
      } else if (action === 'logout') {
        if (!models.getProvider(provider) && !(await credentials.list()).some(entry => entry.providerId === provider)) {
          throw new CredentialError('unknown-provider');
        }
        await credentials.delete(provider);
      } else if (action === 'test') {
        failure = 'test-failed';
        await testModel(models, request);
      } else throw new CredentialError('login-failed');
    }
    return { status: 'done' };
  } catch (error) {
    return { status: 'error', code: error instanceof CredentialError ? error.message : failure };
  }
}
