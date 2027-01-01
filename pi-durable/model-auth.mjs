import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { registerLazyBedrockProvider } from '@earendil-works/pi-ai/lazy-bedrock-provider';
import { registerLazyOAuthFlows } from '@earendil-works/pi-ai/lazy-oauth';
import { FileAuthStorageBackend } from '#pi-core/auth-storage.js';
import { ModelRuntime } from '#pi-core/model-runtime.js';
import { getConfigValueEnvVarNames, isCommandConfigValue, resolveConfigValue } from '#pi-core/resolve-config-value.js';

// Bundle the SDK's provider loaders rather than looking up files in an installed Pi.
registerLazyOAuthFlows();
registerLazyBedrockProvider();

export class CredentialError extends Error {}

export function literalKey(key) {
  if (typeof key !== 'string' || !key.trim() || key !== key.trim() || /[\x00-\x1f\x7f]/.test(key)
      || isCommandConfigValue(key) || getConfigValueEnvVarNames(key).length) {
    throw new CredentialError('invalid-key');
  }
  return key;
}

function usable(credential) {
  const present = value => typeof value === 'string' && value.trim().length > 0;
  if (credential === undefined) throw new CredentialError('auth-missing');
  if (credential?.type === 'api_key' && present(credential.key)) return credential;
  if (credential?.type === 'oauth' && present(credential.access) && present(credential.refresh) && Number.isFinite(credential.expires)) {
    return credential;
  }
  throw new CredentialError('auth-invalid');
}

function parseFile(text) {
  let entries;
  try { entries = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new CredentialError('auth-invalid'); }
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new CredentialError('auth-invalid');
  return entries;
}

// AuthStorage.read resolves commands and can return a cached snapshot on read failure.
// Use its SDK file backend directly so each request sees the current file or fails closed.
export function credentialStore({ authFile, managed, nativeWorkflow }) {
  const file = new FileAuthStorageBackend(authFile);
  async function locked(operation, options, create = false) {
    // FileAuthStorageBackend creates an empty file on first lock, even for a read.
    if (!create) {
      try { await stat(authFile); }
      catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      }
    }
    return file.withLockAsync(async text => operation(parseFile(text)), options);
  }
  function modify(id, update, options, create = false) {
    return locked(async entries => {
      const current = Object.hasOwn(entries, id) ? entries[id] : undefined;
      const next = await update(current);
      // The SDK rechecks expiry under this lock. Undefined keeps the winning rotation.
      if (next === undefined) return { result: current };
      Object.defineProperty(entries, id, { value: usable(next), enumerable: true });
      return { result: next, next: JSON.stringify(entries, null, 2) };
    }, options, create);
  }
  return {
    async read(id, options) {
      const credential = usable(await locked(entries => ({ result: Object.hasOwn(entries, id) ? entries[id] : undefined }), options));
      if (credential.type !== 'api_key') return credential;
      if (managed || nativeWorkflow) literalKey(credential.key);
      else credential.key = resolveConfigValue(credential.key, credential.env);
      return usable(credential);
    },
    async list(options) {
      const entries = await locked(result => ({ result }), options);
      return Object.entries(entries ?? {}).map(([providerId, credential]) => {
        const type = credential?.type;
        if (type !== 'api_key' && type !== 'oauth') throw new CredentialError('auth-invalid');
        return { providerId, type };
      });
    },
    modify,
    save(id, credential, options) {
      if (!managed) throw new CredentialError('auth-invalid');
      return modify(id, () => credential, options, true);
    },
    delete(id, options) {
      if (!managed) throw new CredentialError('auth-invalid');
      return locked(entries => {
        delete entries[id];
        return { next: JSON.stringify(entries, null, 2) };
      }, options);
    },
  };
}

export function modelRuntime(authFile, credentials) {
  return ModelRuntime.create({
    credentials,
    modelsPath: join(dirname(authFile), 'models.json'),
    refreshOnCreate: false,
  });
}
