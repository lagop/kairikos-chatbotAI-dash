// =============================================================================
// 02/12/2026 — reparto de botones de la tarjeta de Meta del chatbot
// (lib/meta-connect-buttons.ts) y guardas de la propia tarjeta
// (components/portal/MetaChannelCard.tsx), que corre en el navegador y aquí
// no se puede montar: se lee su código fuente, como en
// meta-signup-diagnostic.test.ts.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { metaConnectButtons, joinSpanish } from '@/lib/meta-connect-buttons';

const BOTH = { appId: 'app_1', whatsappConfigId: '1060055623097597', pagesConfigId: '4629266477305190' };

describe('metaConnectButtons', () => {
  it('tarifa con los tres canales y las dos configuraciones: los dos botones', () => {
    const b = metaConnectButtons({ ...BOTH, allowedChannels: ['web', 'telegram', 'whatsapp', 'messenger', 'instagram'] });
    expect(b.whatsapp).toBe('available');
    expect(b.pages).toBe('available');
    expect(b.pagesLabel).toBe('Messenger e Instagram');
    expect(b.planLabel).toBe('WhatsApp, Messenger e Instagram');
  });

  it('tarifa solo de WhatsApp: no ofrece Messenger ni Instagram', () => {
    const b = metaConnectButtons({ ...BOTH, allowedChannels: ['web', 'whatsapp'] });
    expect(b.whatsapp).toBe('available');
    expect(b.pages).toBe('not_in_plan');
    expect(b.pagesLabel).toBe('');
    expect(b.planLabel).toBe('WhatsApp');
  });

  it('tarifa sin WhatsApp: solo el botón de páginas', () => {
    const b = metaConnectButtons({ ...BOTH, allowedChannels: ['messenger', 'instagram'] });
    expect(b.whatsapp).toBe('not_in_plan');
    expect(b.pages).toBe('available');
  });

  it('el botón de páginas nombra solo los canales que la tarifa tiene', () => {
    expect(metaConnectButtons({ ...BOTH, allowedChannels: ['messenger'] }).pagesLabel).toBe('Messenger');
    expect(metaConnectButtons({ ...BOTH, allowedChannels: ['instagram'] }).pagesLabel).toBe('Instagram');
    expect(metaConnectButtons({ ...BOTH, allowedChannels: ['whatsapp', 'messenger'] }).planLabel).toBe('WhatsApp y Messenger');
  });

  it('sin la configuración de Messenger e Instagram, ese botón no sale aunque la tarifa lo incluya', () => {
    const b = metaConnectButtons({ ...BOTH, pagesConfigId: null, allowedChannels: ['whatsapp', 'messenger', 'instagram'] });
    expect(b.whatsapp).toBe('available');
    expect(b.pages).toBe('not_configured');
  });

  it('una configuración vacía o con espacios cuenta como no puesta', () => {
    const b = metaConnectButtons({ ...BOTH, whatsappConfigId: '  ', pagesConfigId: '', allowedChannels: ['whatsapp', 'messenger'] });
    expect(b.whatsapp).toBe('not_configured');
    expect(b.pages).toBe('not_configured');
  });

  it('sin App ID no hay ningún botón', () => {
    const b = metaConnectButtons({ ...BOTH, appId: null, allowedChannels: ['whatsapp', 'messenger', 'instagram'] });
    expect(b.whatsapp).toBe('not_configured');
    expect(b.pages).toBe('not_configured');
  });

  it('una tarifa sin canales de Meta no tiene ninguno', () => {
    const b = metaConnectButtons({ ...BOTH, allowedChannels: ['web', 'telegram'] });
    expect(b.whatsapp).toBe('not_in_plan');
    expect(b.pages).toBe('not_in_plan');
    expect(b.planLabel).toBe('');
  });
});

describe('joinSpanish', () => {
  it('usa «e» delante de i- y «y» en el resto', () => {
    expect(joinSpanish([])).toBe('');
    expect(joinSpanish(['WhatsApp'])).toBe('WhatsApp');
    expect(joinSpanish(['Messenger', 'Instagram'])).toBe('Messenger e Instagram');
    expect(joinSpanish(['WhatsApp', 'Messenger'])).toBe('WhatsApp y Messenger');
  });
});

describe('MetaChannelCard (código fuente)', () => {
  const src = readFileSync(join(process.cwd(), 'src/components/portal/MetaChannelCard.tsx'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  it('decide los botones con metaConnectButtons, no con una regla propia', () => {
    expect(code).toContain('metaConnectButtons(');
    expect(code).toContain("buttons.whatsapp === 'available'");
    expect(code).toContain("buttons.pages === 'available'");
  });

  it('cada botón abre su propia configuración', () => {
    expect(code).toMatch(/flow === 'whatsapp' \? metaConfigId : metaPagesConfigId/);
    expect(code).toContain('config_id: configId');
  });

  it('dice a complete-signup qué flujo es y solo manda el número en el de WhatsApp', () => {
    expect(code).toMatch(/\bflow,/);
    expect(code).toMatch(/whatsapp: flow === 'whatsapp' \?/);
  });

  it('la variación General no lleva extras de registro insertado', () => {
    expect(code).not.toContain('extras');
  });
});

describe('MetaSignupDiagnosticPanel — modo Messenger e Instagram', () => {
  const src = readFileSync(join(process.cwd(), 'src/components/admin/MetaSignupDiagnosticPanel.tsx'), 'utf8');

  it('prueba la configuración de páginas sin extras, igual que el botón del cliente', () => {
    expect(src).toContain('pages: null');
    expect(src).toMatch(/mode === 'pages' \? pagesConfigId/);
    expect(src).toContain("...(EXTRAS[mode] ? { extras: EXTRAS[mode] } : {})");
  });
});
