// =============================================================================
// WP: conexión de canales — unit tests for src/lib/meta-business.ts.
//
// Mocked-fetch coverage for the Graph API shapes (mirrors
// google-business.test.ts's structure) plus a real encrypt/decrypt
// round-trip via channel-crypto.ts. Explicitly NOT a live-API test —
// there is no real Meta App configured anywhere this session had access
// to; these assert the request/response contract this code was written
// against, not that Meta's actual API still matches it.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  fetch: vi.fn(),
  logError: vi.fn(),
  resolveActiveMetaCredentials: vi.fn(),
}));

vi.stubGlobal('fetch', mockState.fetch);

vi.mock('@/lib/observability', () => ({
  logError: (...args: unknown[]) => mockState.logError(...args),
}));

// DB-first resolution for the app id/secret pair — defaults (in
// beforeEach) to resolving straight from process.env, so these tests
// exercise the same env-driven behavior they did before this pair
// moved to /admin/portal/settings/meta.
vi.mock('@/lib/meta-credentials', () => ({
  resolveActiveMetaCredentials: (...args: unknown[]) => mockState.resolveActiveMetaCredentials(...args),
}));

import {
  isMetaSignupConfigured,
  isCoexistenceSignupConfigured,
  exchangeCodeForToken,
  exchangeForLongLivedToken,
  fetchPagesWithInstagram,
  revokeMetaAccess,
  encryptMetaToken,
  decryptMetaToken,
  isBrowserUserTokenForApp,
  verifyBrowserUserToken,
} from '@/lib/meta-business';

const ENV_KEYS = [
  'META_APP_ID',
  'META_APP_SECRET',
  'META_CONFIG_ID',
  'META_COEXISTENCE_CONFIG_ID',
  'META_GRAPH_API_VERSION',
  'CHANNEL_CREDENTIAL_ENCRYPTION_KEY',
] as const;

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  mockState.fetch.mockReset();
  mockState.logError.mockReset();
  // Mirrors resolveActiveMetaCredentials' own env-fallback behavior, so
  // tests below that set/delete these env vars mid-test still exercise
  // the same "unconfigured" / "configured" transitions they did before
  // this pair moved to /admin/portal/settings/meta.
  mockState.resolveActiveMetaCredentials.mockReset().mockImplementation(async () => {
    const appId = process.env.META_APP_ID;
    const appSecret = process.env.META_APP_SECRET;
    if (!appId || !appSecret) return null;
    return {
      appId,
      appSecret,
      configId: process.env.META_CONFIG_ID ?? null,
      coexistenceConfigId: process.env.META_COEXISTENCE_CONFIG_ID ?? null,
    };
  });
  process.env.META_APP_ID = 'app_123';
  process.env.META_APP_SECRET = 'app_secret_123';
  process.env.META_CONFIG_ID = 'config_123';
  process.env.CHANNEL_CREDENTIAL_ENCRYPTION_KEY = 'a'.repeat(64);
});

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

describe('isMetaSignupConfigured', () => {
  it('true when all three env vars are set', async () => {
    expect(await isMetaSignupConfigured()).toBe(true);
  });

  it('false when META_CONFIG_ID is missing', async () => {
    delete process.env.META_CONFIG_ID;
    expect(await isMetaSignupConfigured()).toBe(false);
  });

  it('true from a DB-stored pair alone, with no env vars set', async () => {
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    delete process.env.META_CONFIG_ID;
    mockState.resolveActiveMetaCredentials.mockResolvedValue({
      appId: 'db_app_id',
      appSecret: 'db_app_secret',
      configId: 'db_config_id',
      coexistenceConfigId: null,
    });
    expect(await isMetaSignupConfigured()).toBe(true);
  });
});

describe('isCoexistenceSignupConfigured', () => {
  // 2026-09-16 — Coexistence usa la MISMA configuración que el chatbot; lo
  // que la activa es extras.featureType (meta-signup-extras.ts).
  it('true con solo la configuración del chatbot — no hace falta otra', async () => {
    expect(await isCoexistenceSignupConfigured()).toBe(true);
  });

  it('false sin ninguna configuración', async () => {
    delete process.env.META_CONFIG_ID;
    expect(await isCoexistenceSignupConfigured()).toBe(false);
  });

  it('true once META_COEXISTENCE_CONFIG_ID is set alongside the app credentials', async () => {
    process.env.META_COEXISTENCE_CONFIG_ID = 'coexistence_config_123';
    expect(await isCoexistenceSignupConfigured()).toBe(true);
    // The standard flow's gate is unaffected either way.
    expect(await isMetaSignupConfigured()).toBe(true);
  });

  it('false when the app id/secret are missing even if the coexistence config id is set', async () => {
    process.env.META_COEXISTENCE_CONFIG_ID = 'coexistence_config_123';
    delete process.env.META_APP_ID;
    expect(await isCoexistenceSignupConfigured()).toBe(false);
  });
});

describe('exchangeCodeForToken', () => {
  it('returns the access token on success', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({ access_token: 'short_lived_token', expires_in: 5400 }));
    const result = await exchangeCodeForToken('auth_code_1');
    expect(result).toEqual({ accessToken: 'short_lived_token', expiresIn: 5400 });
    expect(mockState.fetch).toHaveBeenCalledWith(expect.stringContaining('code=auth_code_1'), expect.anything());
  });

  it('returns null on a non-ok response', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({ error: 'invalid' }, false, 400));
    const result = await exchangeCodeForToken('bad_code');
    expect(result).toBeNull();
  });

  it('returns null and logs on a network error, never throws', async () => {
    mockState.fetch.mockRejectedValue(new Error('ECONNRESET'));
    const result = await exchangeCodeForToken('code');
    expect(result).toBeNull();
    expect(mockState.logError).toHaveBeenCalled();
  });

  it('throws when META_APP_ID/META_APP_SECRET are unset', async () => {
    delete process.env.META_APP_ID;
    await expect(exchangeCodeForToken('code')).rejects.toThrow('META_APP_ID/META_APP_SECRET not configured');
  });
});

describe('exchangeForLongLivedToken', () => {
  it('returns the long-lived token on success', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({ access_token: 'long_lived_token', expires_in: 5183944 }));
    const result = await exchangeForLongLivedToken('short_lived_token');
    expect(result).toEqual({ accessToken: 'long_lived_token', expiresIn: 5183944 });
    expect(mockState.fetch).toHaveBeenCalledWith(expect.stringContaining('grant_type=fb_exchange_token'), expect.anything());
  });

  it('returns null on failure', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({}, false, 500));
    const result = await exchangeForLongLivedToken('x');
    expect(result).toBeNull();
  });
});

describe('fetchPagesWithInstagram', () => {
  it('maps pages and their linked Instagram account when present', async () => {
    mockState.fetch.mockResolvedValue(
      jsonResponse({
        data: [
          { id: 'page_1', name: 'Peluquería Aurora', instagram_business_account: { id: 'ig_1' }, access_token: 'page_token_1' },
          { id: 'page_2', name: 'Aurora Spa' },
        ],
      }),
    );
    const result = await fetchPagesWithInstagram('token_1');
    expect(result).toEqual([
      { pageId: 'page_1', pageName: 'Peluquería Aurora', instagramAccountId: 'ig_1', pageAccessToken: 'page_token_1' },
      { pageId: 'page_2', pageName: 'Aurora Spa', instagramAccountId: null, pageAccessToken: null },
    ]);
    // 02/12/2026 — sin pedir access_token, Meta no devuelve el token de la
    // página y Messenger/Instagram acabarían con el de usuario.
    const url = String(mockState.fetch.mock.calls[0][0]);
    expect(new URL(url).searchParams.get('fields')).toContain('access_token');
  });

  it('returns an empty array on a non-ok response', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({}, false, 401));
    await expect(fetchPagesWithInstagram('token')).resolves.toEqual([]);
  });

  it('returns an empty array and logs on a network error, never throws', async () => {
    mockState.fetch.mockRejectedValue(new Error('network down'));
    await expect(fetchPagesWithInstagram('token')).resolves.toEqual([]);
    expect(mockState.logError).toHaveBeenCalled();
  });
});

describe('revokeMetaAccess', () => {
  it('returns true on a successful DELETE', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({ success: true }));
    await expect(revokeMetaAccess('token')).resolves.toBe(true);
    expect(mockState.fetch).toHaveBeenCalledWith(expect.stringContaining('/me/permissions'), expect.objectContaining({ method: 'DELETE' }));
  });

  it('returns false (not throws) on failure', async () => {
    mockState.fetch.mockRejectedValue(new Error('boom'));
    await expect(revokeMetaAccess('token')).resolves.toBe(false);
  });
});

describe('encryptMetaToken / decryptMetaToken — round trip (real AES-256-GCM)', () => {
  it('decrypts back to the original plaintext', () => {
    const plaintext = 'EAAG-example-long-lived-token';
    const encrypted = encryptMetaToken(plaintext);
    expect(decryptMetaToken(encrypted)).toBe(plaintext);
  });
});

// =============================================================================
// 03/12/2026 — el flujo de Messenger e Instagram manda el token de usuario
// del SDK (su code no se puede canjear: Meta #100/36008).
// =============================================================================
describe('isBrowserUserTokenForApp', () => {
  const ok = { data: { app_id: 'app_123', type: 'USER', is_valid: true } };
  it('acepta un token de usuario válido de esta app', () => {
    expect(isBrowserUserTokenForApp(ok, 'app_123')).toBe(true);
  });
  it('acepta app_id numérico', () => {
    expect(isBrowserUserTokenForApp({ data: { ...ok.data, app_id: 2794474267589286 } }, '2794474267589286')).toBe(true);
  });
  it('rechaza un token de OTRA app', () => {
    expect(isBrowserUserTokenForApp({ data: { ...ok.data, app_id: 'otra_app' } }, 'app_123')).toBe(false);
  });
  it('rechaza un token inválido o que no es de usuario', () => {
    expect(isBrowserUserTokenForApp({ data: { ...ok.data, is_valid: false } }, 'app_123')).toBe(false);
    expect(isBrowserUserTokenForApp({ data: { ...ok.data, type: 'PAGE' } }, 'app_123')).toBe(false);
  });
  it('rechaza respuestas sin data', () => {
    expect(isBrowserUserTokenForApp({ error: { message: 'x' } }, 'app_123')).toBe(false);
    expect(isBrowserUserTokenForApp(null, 'app_123')).toBe(false);
  });
});

describe('verifyBrowserUserToken', () => {
  it('pregunta a debug_token con el token de la app', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({ data: { app_id: 'app_123', type: 'USER', is_valid: true } }));
    expect(await verifyBrowserUserToken('tok_usuario')).toBe(true);
    const url = String(mockState.fetch.mock.calls[0][0]);
    expect(url).toContain('/debug_token');
    expect(url).toContain('input_token=tok_usuario');
    expect(url).toContain(`access_token=${encodeURIComponent('app_123|app_secret_123')}`);
  });
  it('false si Meta responde con error o la red falla, nunca lanza', async () => {
    mockState.fetch.mockResolvedValue(jsonResponse({ error: {} }, false, 400));
    expect(await verifyBrowserUserToken('tok')).toBe(false);
    mockState.fetch.mockRejectedValue(new Error('ECONNRESET'));
    expect(await verifyBrowserUserToken('tok')).toBe(false);
  });
});

describe('exchangeCodeForToken — el rechazo de Meta se registra', () => {
  it('registra el código y el subcódigo de Meta', async () => {
    mockState.fetch.mockResolvedValue(
      jsonResponse({ error: { message: 'Error validating verification code', code: 100, error_subcode: 36008 } }, false, 400),
    );
    expect(await exchangeCodeForToken('code')).toBeNull();
    expect(mockState.logError).toHaveBeenCalledWith(
      'meta_business.exchange_code_rejected',
      expect.any(Error),
      expect.objectContaining({ code: 100, subcode: 36008 }),
      'warn',
    );
  });
});
