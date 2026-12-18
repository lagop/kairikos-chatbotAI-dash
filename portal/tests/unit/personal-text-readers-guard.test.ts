// =============================================================================
// Ningún lector se olvida de que el texto puede estar cifrado (18/12/2026).
//
// Un archivo que saca de la base uno de estos campos sin pasar por
// lib/personal-text-crypto.ts enseñaría `kte1:…` en pantalla o, en las
// conversaciones, tomaría el historial por vacío y lo borraría al guardar. No
// da error de tipos (un Json admite una cadena) ni falla ningún otro test.
//
// La regla es por archivo y por texto, así que no ve un campo que viaje a otro
// archivo dentro de la fila: por eso quien hace la consulta es quien descifra.
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../src');

/** Modelo de Prisma → los campos con texto de personas. */
const FIELDS: Record<string, string> = {
  chatbotConversation: 'transcript',
  conversation: 'transcript',
  conversationDigest: 'summaryText|highlights',
  lead: 'summary|scoreReason',
  channelWebhookDelivery: 'payload',
  chatbotBooking: 'serviceName|customerName',
  callEvent: 'transcript',
  jobCaptureDraft: 'transcript|extracted',
  job: 'rawCapture',
  serviceQuote: 'rawCapture|description',
  recallDigest: 'rawResponse',
  villaBookingRequest: 'message',
  carteraEnquiry: 'payload',
  supportRequest: 'subject|message',
};

/** Los que nombran el campo y no necesitan descifrarlo. */
const ALLOWED: Record<string, string> = {
  'app/api/admin/portal/prospecting/web-draft/[leadId]/route.ts': 'descifra addressFromLeadSummary',
  'app/borrador/[token]/route.ts': 'descifra addressFromLeadSummary, dentro de leadDraftSubject',
  'lib/web-draft-editor.ts': 'descifra addressFromLeadSummary, dentro de leadDraftSubject',
  'lib/web-draft-sweep.ts': 'descifra addressFromLeadSummary',
  'lib/places-retention.ts': 'solo escribe summary: lo vacía o lo renueva con Google',
  'lib/retention-purge.ts': 'solo vacía los campos',
  'lib/processor-retention.ts': 'solo vacía el payload',
  'lib/prospecting.ts': 'solo escribe summary al crear el prospecto',
  'lib/recall-transcription.ts': 'solo mira si ya hay transcripción y la escribe',
};

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return files(full);
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');

function readsPersonalText(code: string): string[] {
  return Object.entries(FIELDS)
    .filter(([model, fields]) => {
      const reads = new RegExp(`\\.${model}\\.(find|update|upsert)\\w*\\(|\\b${model}: \\{\\s*select`).test(code);
      return reads && new RegExp(`\\b(${fields})\\b`).test(code);
    })
    .map(([model]) => model);
}

describe('lectores de textos de personas', () => {
  const offenders = new Map<string, string[]>();
  for (const file of files(SRC)) {
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    const models = readsPersonalText(code);
    if (models.length > 0 && !/from '[^']*\/personal-text-crypto'/.test(code)) {
      offenders.set(path.relative(SRC, file).replace(/\\/g, '/'), models);
    }
  }

  it('todos pasan por personal-text-crypto o explican por qué no', () => {
    const unexplained = [...offenders].filter(([file]) => !(file in ALLOWED)).map(([f, m]) => `${f} (${m.join(', ')})`);
    expect(unexplained).toEqual([]);
  });

  it('la lista de excepciones no guarda entradas que ya no hacen falta', () => {
    expect(Object.keys(ALLOWED).filter((file) => !offenders.has(file))).toEqual([]);
  });
});
