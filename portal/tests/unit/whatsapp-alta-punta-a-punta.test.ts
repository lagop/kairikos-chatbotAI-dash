// =============================================================================
// 10/12/2026 — alta de WhatsApp de punta a punta: las piezas puras.
//   - registerPhoneNumber (whatsapp-api.ts): POST /{id}/register.
//   - deriveWhatsAppTwoStepPin (whatsapp-two-step-pin.ts): el PIN de 6 dígitos.
//   - parseEmbeddedSignupMessage (meta-embedded-signup-sdk.ts): los avisos de
//     la ventana de Meta, en texto o ya como objeto.
// La ruta que las usa se prueba en channels-meta-routes.test.ts.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({ fetch: vi.fn(), logError: vi.fn() }));

vi.stubGlobal('fetch', mockState.fetch);

vi.mock('@/lib/observability', () => ({
  logError: (...args: unknown[]) => mockState.logError(...args),
}));

import { registerPhoneNumber } from '@/lib/whatsapp-api';
import { deriveWhatsAppTwoStepPin } from '@/lib/whatsapp-two-step-pin';
import { parseEmbeddedSignupMessage } from '@/lib/meta-embedded-signup-sdk';

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  mockState.fetch.mockReset();
  mockState.logError.mockReset();
});

describe('registerPhoneNumber', () => {
  it('POST a /{phone_number_id}/register con messaging_product y el PIN', async () => {
    mockState.fetch.mockResolvedValueOnce(jsonResponse({ success: true }));
    const result = await registerPhoneNumber('tok', '400500600', '123456');
    expect(result).toEqual({ ok: true, data: { success: true } });
    const [url, init] = mockState.fetch.mock.calls[0];
    expect(url).toContain('/400500600/register');
    expect(url).toContain('access_token=tok');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ messaging_product: 'whatsapp', pin: '123456' });
  });

  it('devuelve el código de Meta cuando lo rechaza (p. ej. 133016, demasiados intentos)', async () => {
    mockState.fetch.mockResolvedValueOnce(jsonResponse({ error: { message: 'rate limit', code: 133016 } }, false, 400));
    const result = await registerPhoneNumber('tok', '400500600', '123456');
    expect(result).toMatchObject({ ok: false, code: 133016, error: 'rate limit' });
  });
});

describe('deriveWhatsAppTwoStepPin', () => {
  it('seis dígitos, siempre el mismo para el mismo número y la misma clave', () => {
    const pin = deriveWhatsAppTwoStepPin('400500600', KEY_A);
    expect(pin).toMatch(/^[0-9]{6}$/);
    expect(deriveWhatsAppTwoStepPin('400500600', KEY_A)).toBe(pin);
  });

  it('cambia con el número y con la clave', () => {
    const pin = deriveWhatsAppTwoStepPin('400500600', KEY_A);
    expect(deriveWhatsAppTwoStepPin('700800900', KEY_A)).not.toBe(pin);
    expect(deriveWhatsAppTwoStepPin('400500600', KEY_B)).not.toBe(pin);
  });

  it('sin clave no inventa un PIN', () => {
    expect(() => deriveWhatsAppTwoStepPin('400500600', '')).toThrow();
  });
});

describe('parseEmbeddedSignupMessage', () => {
  const FINISH = {
    type: 'WA_EMBEDDED_SIGNUP',
    event: 'FINISH',
    data: { phone_number_id: '400500600', waba_id: '100200300', business_id: '1' },
  };

  it('lee el aviso en texto JSON, como lo manda Meta', () => {
    expect(parseEmbeddedSignupMessage(JSON.stringify(FINISH))).toEqual(FINISH);
  });

  it('y también si ya llega como objeto', () => {
    expect(parseEmbeddedSignupMessage(FINISH)).toEqual(FINISH);
  });

  it('ignora los mensajes internos del SDK y lo que no es JSON', () => {
    expect(parseEmbeddedSignupMessage('xd_action=proxy_ready')).toBeNull();
    expect(parseEmbeddedSignupMessage(JSON.stringify({ type: 'other' }))).toBeNull();
    expect(parseEmbeddedSignupMessage(null)).toBeNull();
    expect(parseEmbeddedSignupMessage(42)).toBeNull();
  });

  it('lee CANCEL y ERROR para poder explicar qué pasó', () => {
    expect(
      parseEmbeddedSignupMessage(JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE_NUMBER_SETUP' } })),
    ).toMatchObject({ event: 'CANCEL', data: { current_step: 'PHONE_NUMBER_SETUP' } });
    expect(
      parseEmbeddedSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: { error_message: 'Número no válido' } }),
    ).toMatchObject({ event: 'ERROR', data: { error_message: 'Número no válido' } });
  });
});

describe('los caminos que NUNCA registran el número', () => {
  // Coexistence (el número sigue en la app del móvil) y la conexión manual
  // (el número ya está registrado): registrarlos otra vez los rompe.
  it('ni recall-meta.ts ni chatbot-meta-manual.ts llaman a registerPhoneNumber', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    for (const file of ['src/lib/recall-meta.ts', 'src/lib/chatbot-meta-manual.ts']) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source).not.toMatch(/registerPhoneNumber|\/register['"`]/);
    }
  });
});
