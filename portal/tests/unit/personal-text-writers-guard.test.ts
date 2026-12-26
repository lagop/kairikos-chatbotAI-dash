// =============================================================================
// Ninguna escritura de la fase A guarda en claro (PR 4, 21/12/2026).
//
// En cada archivo que crea o actualiza uno de estos modelos, toda propiedad
// con el nombre de uno de sus campos tiene que valer sealText(...)/sealJson(...)
// o vaciar el campo (null). Una escritura nueva que se lo salte guardaría en
// claro lo que una persona le contó a una clínica, sin que falle nada más.
//
// La regla es por texto, así que también ve lecturas y tipos con ese nombre
// en el mismo archivo: se admiten las formas que no escriben (tipos, `true`
// de un select, readText/openJson) y lo demás va a la lista de abajo, con su
// motivo. No ve un objeto montado en otra variable (`data: next`): por eso esa
// variable también lleva el campo ya cifrado.
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../src');

/** Modelo de Prisma → los campos de las fases A y B del plan. */
const FIELDS: Record<string, string[]> = {
  chatbotConversation: ['transcript'],
  conversationDigest: ['summaryText', 'highlights'],
  lead: ['summary', 'scoreReason'],
  channelWebhookDelivery: ['payload'],
  chatbotBooking: ['serviceName', 'customerName'],
  // Fase B (PR 6, 22/12/2026).
  callEvent: ['transcript'],
  jobCaptureDraft: ['transcript', 'extracted'],
  job: ['rawCapture'],
  serviceQuote: ['description', 'rawCapture'],
  recallDigest: ['rawResponse'],
  villaBookingRequest: ['message'],
  carteraEnquiry: ['payload'],
  supportRequest: ['subject', 'message'],
};

/** Valores que no guardan texto en claro. */
const SAFE_VALUE = [
  /^seal(Text|Json)\(/,
  /^null\b/,
  /^(true|false)\b/,
  /^(read|open)(Text|Json)\(/,
  /^(string|number|boolean|unknown|Prisma\.|Record<|readonly\b|Array<|[A-Z]\w*(\[\])?\s*[|;,]|[A-Z]\w*\[\]$)/,
  /^\{ not: null \}/,
  /^EMPTY\b/,
  /^\{ equals: EMPTY$/,
];

/** Archivo → líneas (recortadas) que se aceptan, con el motivo. */
const ALLOWED: Record<string, Record<string, string>> = {
  'lib/cartera/enquiries.ts': {
    'const summary = describeEnquiry(input.kind, payload, refs);': 'argumento de una función, no un campo que se guarde',
    'summary,': 'objetos para copyAsLead (que cifra al guardar) y para el correo a la agencia',
    'summary: e.summary,': 'correo a la agencia: lleva el texto',
    'summary: payload === UNREADABLE_TEXT ? UNREADABLE_TEXT : describeEnquiry(r.kind, (payload ?? {}) as Record<string, unknown>, r.refs),':
      'pantalla de consultas de la cartera: lectura, no escritura',
  },
  'lib/chatbot-booking-cancel.ts': {
    'customerName: row.customerName,': 'aviso al negocio: la fila ya viene leída (listCancellableBookings)',
    'customerName: vars.customerName,': 'correo al negocio: lleva el texto',
  },
  'lib/chatbot-bookings.ts': {
    'customerName: input.customerName,': 'aviso al negocio (notifyBusiness): lleva el texto; la fila se guarda cifrada más arriba',
  },
  'lib/conversation-digest.ts': {
    'summaryText,': 'correo del resumen: lleva el texto; la fila se guarda cifrada más arriba',
    'highlights,': 'correo del resumen: lleva el texto',
  },
  'lib/leads.ts': {
    'summary: createdSummary,': 'correo al negocio y envío al CRM: llevan el texto',
    'scoreReason: createdScoreReason,': 'correo al negocio y envío al CRM: llevan el texto',
    'scoreReason: fields.scoreReason != null ? sealText(fields.scoreReason) : existing.scoreReason,':
      'lo nuevo se cifra; lo que no cambia se vuelve a guardar tal cual estaba',
  },
  'lib/places-retention.ts': {
    'summary: placesSummary(details.data.formattedAddress),':
      'objeto devuelto a la ficha; al guardarlo, summary: sealText(fields.summary) lo sustituye',
  },
  'lib/website-form.ts': {
    'summary,': 'correo al negocio sin bandeja de solicitudes: lleva el texto',
  },
};

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return files(full);
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

function plaintextWrites(code: string): string[] {
  const fields = Object.entries(FIELDS)
    .filter(([model]) => new RegExp(`\\.${model}\\.(create|createMany|update|updateMany|upsert)\\(`).test(code))
    .flatMap(([, f]) => f);
  if (fields.length === 0) return [];
  const found: string[] = [];
  const re = new RegExp(`(?:^\\s*|[{,]\\s*)(${fields.join('|')})(\\??:\\s*([^,}\\n]*)|\\s*[,}]|\\s*$)`, 'gm');
  for (const line of code.split('\n')) {
    for (const m of line.matchAll(re)) {
      const value = (m[3] ?? '').trim();
      if (m[3] !== undefined && SAFE_VALUE.some((s) => s.test(value))) continue;
      found.push(line.trim());
    }
  }
  return found;
}

describe('la regla de la prueba', () => {
  const write = (body: string) => `await prisma.lead.update({ where: { id }, data: ${body} });`;
  it('ve una escritura en claro, en su línea o en la misma que data', () => {
    expect(plaintextWrites(write('{\n  summary: text,\n}'))).toEqual(['summary: text,']);
    expect(plaintextWrites(write('{ summary }'))).toHaveLength(1);
    expect(plaintextWrites(write('{ status, scoreReason: why }'))).toHaveLength(1);
    expect(plaintextWrites(write('{ summary: sealText(text), scoreReason: why }'))).toHaveLength(1);
  });
  it('acepta lo cifrado, lo vacío y los archivos que no escriben esos modelos', () => {
    expect(plaintextWrites(write('{ summary: sealText(text), scoreReason: null }'))).toEqual([]);
    expect(plaintextWrites('const x = { summary: text };')).toEqual([]);
  });
});

describe('escrituras de textos de personas', () => {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const file of files(SRC)) {
    const rel = path.relative(SRC, file).replace(/\\/g, '/');
    for (const line of plaintextWrites(stripComments(fs.readFileSync(file, 'utf8')))) {
      if (ALLOWED[rel]?.[line] !== undefined) used.add(`${rel}: ${line}`);
      else offenders.push(`${rel}: ${line}`);
    }
  }

  it('todas cifran con sealText/sealJson o vacían el campo', () => {
    expect(offenders).toEqual([]);
  });

  it('la lista de excepciones no guarda entradas que ya no hacen falta', () => {
    const listed = Object.entries(ALLOWED).flatMap(([f, lines]) => Object.keys(lines).map((l) => `${f}: ${l}`));
    expect(listed.filter((l) => !used.has(l))).toEqual([]);
  });
});
