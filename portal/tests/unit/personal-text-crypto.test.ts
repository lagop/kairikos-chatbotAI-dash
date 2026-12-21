import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UNREADABLE_TEXT,
  UnreadablePersonalTextError,
  isSealed,
  openJson,
  openText,
  personalTextKeyStatus,
  readJson,
  readText,
  sealJson,
  sealText,
} from '@/lib/personal-text-crypto';

// Estos tests cifran: la configuración de vitest guarda en claro por defecto.
beforeEach(() => vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on'));

const KEY_A = 'a1'.repeat(32);
const KEY_B = 'b2'.repeat(32);
const setKey = (value: string) => vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', value);

const reasonOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof UnreadablePersonalTextError) return err.reason;
    throw err;
  }
  return 'no lanzó';
};

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  setKey(KEY_A);
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('ida y vuelta', () => {
  it.each(['Me sangran las encías 🦷', '', 'a'.repeat(50_000)])('un texto vuelve igual', (text) => {
    const sealed = sealText(text);
    expect(isSealed(sealed)).toBe(true);
    if (text) expect(sealed).not.toContain(text);
    expect(openText(sealed)).toBe(text);
  });

  it('una conversación vuelve igual', () => {
    const transcript = [{ role: 'user', content: 'Hola', at: '2026-12-18T10:00:00.000Z' }];
    expect(openJson(sealJson(transcript))).toEqual(transcript);
  });

  it('el mismo texto nunca se cifra igual dos veces', () => {
    expect(sealText('hola')).not.toBe(sealText('hola'));
  });

  it('cada valor lleva el id de la clave que lo cifró', () => {
    const status = personalTextKeyStatus();
    expect(sealText('hola').split(':')[1]).toBe(status.keyId);
    expect(KEY_A).not.toContain(status.keyId);
  });
});

describe('lo que no está cifrado se lee tal cual', () => {
  it('textos, listas, objetos y NULL, también sin clave', () => {
    setKey('');
    expect(openText('Quiere una limpieza')).toBe('Quiere una limpieza');
    expect(openText(null)).toBeNull();
    expect(openJson([{ role: 'user' }])).toEqual([{ role: 'user' }]);
    expect(openJson({})).toEqual({});
    expect(openJson(null)).toBeNull();
  });

  it('lo que alguien teclea con aspecto de cifrado roto es texto normal', () => {
    expect(openText('kte1:hola')).toBe('kte1:hola');
  });
});

describe('un texto ilegible lanza, no sale vacío', () => {
  it('dice por qué', () => {
    const sealed = sealText('hola');
    setKey('');
    expect(reasonOf(() => openText(sealed))).toBe('key_missing');
    setKey('abc');
    expect(reasonOf(() => openText(sealed))).toBe('key_invalid');
    setKey(KEY_B);
    expect(reasonOf(() => openText(sealed))).toBe('key_unknown');
  });

  it('un cifrado manipulado no se da por bueno', () => {
    const parts = sealText('hola mundo').split(':');
    parts[4] = (parts[4][0] === 'A' ? 'B' : 'A') + parts[4].slice(1);
    expect(reasonOf(() => openText(parts.join(':')))).toBe('corrupt');
  });

  it('en una columna Json, un cifrado cortado también lanza', () => {
    expect(reasonOf(() => openJson('kte1:abc'))).toBe('corrupt');
  });

  it('sin clave, o con una mal escrita, no se cifra nada', () => {
    setKey('   ');
    expect(reasonOf(() => sealText('hola'))).toBe('key_missing');
    setKey(`${KEY_A}00`);
    expect(reasonOf(() => sealText('hola'))).toBe('key_invalid');
  });
});

describe('las lecturas para enseñar no tumban la página', () => {
  it('avisan en el log, sin el texto ni el cifrado', () => {
    const sealed = sealText('Me sangran las encías');
    setKey(KEY_B);
    expect(readText(sealed, 'Lead.summary')).toBe(UNREADABLE_TEXT);
    expect(readJson(sealed, 'ChatbotConversation.transcript', null)).toBeNull();
    expect(logged).toHaveBeenCalledTimes(2);
    const line = String(logged.mock.calls[0][0]);
    expect(line).toContain('Lead.summary');
    expect(line).not.toContain(sealed);
    expect(line).not.toContain('encías');
  });

  it('lo legible sale igual que con openText y openJson', () => {
    expect(readText(sealText('hola'), 'x')).toBe('hola');
    expect(readText(null, 'x')).toBeNull();
    expect(readJson(sealJson(['a']), 'x', [])).toEqual(['a']);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe('personalTextKeyStatus', () => {
  it('distingue ausente, mal escrita y buena', () => {
    expect(personalTextKeyStatus()).toEqual({ status: 'ok', keyId: expect.stringMatching(/^[0-9a-f]{12}$/), previous: { status: 'none', keyId: null } });
    setKey('');
    expect(personalTextKeyStatus()).toEqual({ status: 'missing', keyId: null, previous: { status: 'none', keyId: null } });
    setKey('no-es-hexadecimal');
    expect(personalTextKeyStatus()).toEqual({ status: 'invalid', keyId: null, previous: { status: 'none', keyId: null } });
  });

  it('un salto de línea al pegar el secreto no la invalida ni la cambia', () => {
    const { keyId } = personalTextKeyStatus();
    setKey(`${KEY_A}\n`);
    expect(personalTextKeyStatus()).toEqual({ status: 'ok', keyId, previous: { status: 'none', keyId: null } });
  });
});
