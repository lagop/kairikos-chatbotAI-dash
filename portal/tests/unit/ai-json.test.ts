// =============================================================================
// 03/12/2026 — parseJsonObject / stripCodeFence: la valla a medias.
//
// Con el prefill «{» el modelo a veces cierra una valla que nunca abrió
// (`{...}` + «```»). Antes eso daba null y el chatbot contestaba con la
// respuesta genérica de reserva. Ver la cabecera de src/lib/ai-json.ts.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { parseJsonObject, stripCodeFence } from '@/lib/ai-json';
import { parseBotReplyResponse, restorePrefill } from '@/lib/chatbot-reply-ai';

describe('stripCodeFence', () => {
  it('deja el texto igual si no hay valla', () => {
    expect(stripCodeFence('  {"a":1}  ')).toBe('{"a":1}');
  });

  it('quita la valla entera, con y sin «json»', () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('```\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it('quita una valla solo de cierre o solo de apertura', () => {
    expect(stripCodeFence('{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('```json\n{"a":1}')).toBe('{"a":1}');
  });
});

describe('parseJsonObject', () => {
  it('lee el objeto con la valla de cierre suelta (el caso real)', () => {
    expect(parseJsonObject('{\n  "reply": "Sí, lo hacemos"\n}\n```')).toEqual({ reply: 'Sí, lo hacemos' });
  });

  it('lee el objeto con una frase suelta antes o después', () => {
    expect(parseJsonObject('Aquí tienes:\n{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonObject('{"a":1}\nEspero que te sirva.')).toEqual({ a: 1 });
  });

  it('no inventa un objeto de un JSON cortado o mal escrito', () => {
    expect(parseJsonObject('{"reply": "Hola, te cuen')).toBeNull();
    expect(parseJsonObject('{reply: hola}')).toBeNull();
    expect(parseJsonObject('sin json ninguno')).toBeNull();
  });

  it('sigue rechazando lo que no es un objeto plano', () => {
    expect(parseJsonObject('[1,2]')).toBeNull();
    expect(parseJsonObject('null')).toBeNull();
    expect(parseJsonObject('42')).toBeNull();
  });
});

describe('chatbot: respuesta con prefill «{» y valla de cierre', () => {
  it('ya no cae en anthropic_api_invalid_json', () => {
    // Lo que devuelve la API a partir del «{» del prefill.
    const fromApi = '\n  "reply": "Sí, hacemos tiendas online a medida.",\n  "askContact": true\n}\n```';
    const parsed = parseBotReplyResponse(restorePrefill(fromApi));
    expect(parsed).not.toBeNull();
    expect(parsed?.reply).toBe('Sí, hacemos tiendas online a medida.');
  });
});
