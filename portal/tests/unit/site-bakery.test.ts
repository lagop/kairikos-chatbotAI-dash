import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const expand = vi.hoisted(() => vi.fn());
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));
vi.mock('@/lib/site-content-ai', async (orig) => ({ ...(await orig<typeof import('@/lib/site-content-ai')>()), expandDraftToSiteContent: expand }));

import type { PrismaClient } from '@prisma/client';
import { audienceMatches, calleDe, contenidoPanaderia, esPanaderia, textoObrador } from '@/lib/site-bakery';
import { parseSiteContent } from '@/lib/site-content';
import { sampleContext, sectorSamples } from '@/lib/site-content-samples';
import { templateExtraFields } from '@/lib/site-editor-data';
import { renderSiteFiles, templateAssets, type SiteTemplatePart, type SiteTemplateSource } from '@/lib/site-template';
import { pickSiteTemplateForSector } from '@/lib/site-template-jobs';
import { templateAudience } from '@/lib/site-template-structure';
import { designForDraft } from '@/lib/web-draft-design';
import { buildDesignedWebsiteFiles } from '@/lib/website-build';
import { incluirArchivos } from '../../scripts/plantilla-archivos';

const DIR = join(__dirname, '..', '..', 'plantillas', 'restauracion-hogaza');
const read = (part: string) => readFileSync(join(DIR, `${part}.html`), 'utf8');
const HOGAZA: SiteTemplateSource = {
  marco: incluirArchivos(read('marco'), DIR),
  secciones: Object.fromEntries(
    readdirSync(DIR)
      .filter((f) => f.endsWith('.html') && f !== 'marco.html')
      .map((f) => [f.slice(0, -5) as SiteTemplatePart, read(f.slice(0, -5))]),
  ),
  estilo: null,
};
const { estructura } = JSON.parse(readFileSync(join(DIR, 'plantilla.json'), 'utf8')) as { estructura: unknown };

describe('esPanaderia', () => {
  it.each([
    ['Panadería Los Mellizos', null, true],
    ['Tahona del Puerto', 'restaurant', true],
    ['Pan de Miga', null, true],
    ['Panadería y Pastelería Díaz', null, true],
    ['La Espiga', 'bakery', true],
    // Google llama «bakery» también a estas: aquí todo habla de pan
    ['Dulcería Nublo', 'bakery', false],
    ['Pastelería Díaz', 'bakery', false],
    ['Restaurante Panorama', 'restaurant', false],
    ['Company Café', 'cafe', false],
  ])('%s (%s) → %s', (nombre, tipo, esperado) => expect(esPanaderia(nombre, tipo)).toBe(esperado));

  it('una reserva desconocida, o sin saber el negocio, no le vale a nadie', () => {
    expect(audienceMatches(null, undefined)).toBe(true);
    expect(audienceMatches('panaderia', undefined)).toBe(false);
    expect(audienceMatches('floristeria', { businessName: 'Panadería X', primaryType: 'bakery' })).toBe(false);
  });
});

describe('contenidoPanaderia', () => {
  it('cabe en los topes del esquema y cada marca de ejemplo apunta a algo', () => {
    const c = contenidoPanaderia('Las Palmas de Gran Canaria, Las Palmas');
    expect(parseSiteContent(JSON.parse(JSON.stringify(c)))).toEqual({ ok: true, content: c });
    expect(c.datos.antetitulo).toBe('Panadería de masa madre · Las Palmas de Gran Canaria');
    for (const ruta of c.ejemplos) {
      const [raiz, id, ...resto] = ruta.split('.');
      const valor = (raiz === 'bloques' ? resto : ruta.split('.')).reduce<unknown>(
        (v, k) => (v as Record<string, unknown> | undefined)?.[k],
        raiz === 'bloques' ? c.bloques.find((b) => b.id === id) : c.datos,
      );
      expect(valor, ruta).toBeTruthy();
    }
    expect(contenidoPanaderia(null).datos.lema).toBe('Pan de masa madre hecho cada día.');
  });

  it('ningún dato concreto se publica sin que el dueño lo revise', () => {
    const c = contenidoPanaderia('Telde');
    const { servicios, cifras, encargo } = c.datos;
    servicios.forEach((_, i) => expect(c.ejemplos).toContain(`servicios.${i}.precio`));
    cifras.forEach((_, i) => expect(c.ejemplos).toContain(`cifras.${i}.valor`));
    encargo?.recogidas.forEach((_, i) => expect(c.ejemplos).toContain(`encargo.recogidas.${i}.texto`));
    expect(JSON.stringify(c)).not.toMatch(/Luc[ií]a|Andr[ée]s|calle del Horno/i);
  });
});

describe('el obrador, con los datos de cada panadería', () => {
  it.each([
    ['Calle del Horno, 12 · Las Eras', 'la calle del Horno'],
    ['C. León y Castillo, 5, 35003 Las Palmas de Gran Canaria', 'la calle León y Castillo'],
    ['C/ Triana 12', 'la calle Triana'],
    ['C. 29 de Abril, 3', 'la calle 29 de Abril'],
    ['Av. de Canarias, 200', 'la avenida de Canarias'],
    ['P.º de Chil, 1', 'el paseo de Chil'],
    ['Plaza Mayor s/n', 'la plaza Mayor'],
    ['Centro Comercial Las Arenas, local 3', null],
    [null, null],
  ])('%s → %s', (direccion, calle) => expect(calleDe(direccion)).toBe(calle));

  it('sin rellenar es neutro; rellenado, dice lo suyo; escrito a su manera, no se toca', () => {
    const { datos } = contenidoPanaderia('Telde');
    expect(textoObrador({ ...datos, obrador: undefined }, null)).toContain('luz en el obrador. Uno amasa, otro hornea, y la masa madre que empezamos hace años sigue');
    const suyo = { ...datos, obrador: { calle: '', amasa: 'Pino', hornea: 'Chano', desde: '1987' } };
    expect(textoObrador(suyo, 'C. Triana, 12')).toContain('luz en la calle Triana. Pino amasa, Chano hornea, y la masa madre que empezamos en 1987 sigue');
    expect(textoObrador({ sobre: 'Somos dos hermanos.' }, 'C. Triana, 12')).toBe('Somos dos hermanos.');
  });

  it('las reseñas y los nombres de ejemplo solo están en la muestra, nunca en un negocio', () => {
    const pinta = (content: typeof muestra, ctx: typeof ejemplo) =>
      renderSiteFiles(HOGAZA, content, ctx).find((f) => f.path === 'index.html')!.content.toString('utf8');
    const muestra = sectorSamples('panaderia').samples.normal;
    const ejemplo = sampleContext('panaderia', 'normal');
    expect(pinta(muestra, ejemplo).match(/>Reseña de ejemplo</g)).toHaveLength(3);
    expect(pinta(muestra, ejemplo)).toContain('la calle del Horno. Lucía amasa, Andrés hornea, y la masa madre que empezamos en 2016');
    const sinResenas = { ...ejemplo, resenasHtml: null, citasHtml: null };
    const negocio = pinta(contenidoPanaderia('Telde'), sinResenas);
    expect(negocio).not.toMatch(/Reseña de ejemplo|Marta R|Lucía|Andrés|Lo dice el barrio|\{(calle|amasa|hornea|desde)\}/);
  });
});

describe('reserva a panaderías', () => {
  const prisma = {
    siteTemplate: {
      findMany: async () => [
        { id: 'hogaza', estructura, _count: { websites: 0 } },
        { id: 'pizarra', estructura: null, _count: { websites: 9 } },
      ],
      findFirst: async () => ({ id: 'hogaza' }),
      findUnique: async () => ({ ...HOGAZA, estructura, estado: 'aprobada' }),
    },
    prospectingLead: { groupBy: async () => [], findMany: async () => [] },
    prospectingWebDraft: { groupBy: async () => [], findMany: async () => [] },
  } as unknown as PrismaClient;

  it('el reparto solo se la da a una panadería', async () => {
    expect(templateAudience(estructura)).toBe('panaderia');
    const pick = (negocio?: { businessName: string; primaryType: string | null }) => pickSiteTemplateForSector(prisma, 'food', { negocio, random: () => 0 });
    expect(await pick({ businessName: 'Panadería Díaz', primaryType: 'bakery' })).toEqual({ id: 'hogaza' });
    expect(await pick({ businessName: 'Bar Pepe', primaryType: 'bar' })).toEqual({ id: 'pizarra' });
    expect(await pick()).toEqual({ id: 'pizarra' });
  });
});

describe('Hogaza pintada', () => {
  const { context } = sectorSamples('panaderia');
  const home = (borrador: boolean) => {
    const files = renderSiteFiles(HOGAZA, contenidoPanaderia('Telde'), { ...context, borrador });
    return files.find((f) => f.path === 'index.html')!.content.toString('utf8');
  };

  it('en el borrador los fotogramas salen del portal; publicada, de la propia web', async () => {
    // 48 fotogramas y los dos archivos de la letra
    expect(templateAssets(HOGAZA)).toHaveLength(50);
    expect(home(false)).toContain('url(assets/plantilla/hogaza/titulares-latin.woff2)');
    expect(home(true)).toContain('src="/web-draft/plantillas/hogaza/f00.webp"');
    expect(home(false)).toContain('src="assets/plantilla/hogaza/f47.webp"');
    expect(home(false)).not.toContain('/web-draft/plantillas/');
    const files = await buildDesignedWebsiteFiles({
      template: HOGAZA,
      content: contenidoPanaderia('Telde'),
      themeKey: 'food-1',
      businessName: 'Panadería X',
      primaryType: 'bakery',
      phone: null,
      address: null,
      formToken: 'tok',
      portalOrigin: 'https://portal.invalid',
    } as unknown as Parameters<typeof buildDesignedWebsiteFiles>[0]);
    expect(files.filter((f) => f.path.startsWith('assets/plantilla/hogaza/'))).toHaveLength(50);
  });

  it('el menú dice lo de la landing, y los iconos y hornadas salen', () => {
    const html = home(true);
    for (const t of ['Nuestros panes', 'Cómo encargar', 'Horario y tienda']) expect(html).toContain(`>${t}</a>`);
    expect(html).toContain('href="#i-croissant"');
    expect(html.match(/class="k-hornada"/g)).toHaveLength(4);
  });

  it('el editor ofrece sus campos propios', () => {
    expect(templateExtraFields(HOGAZA)).toEqual(expect.arrayContaining(['sellos', 'antetitulo', 'lema', 'capitulos', 'encargo']));
  });
});

describe('designForDraft con una plantilla reservada', () => {
  const con = (estr: unknown) =>
    ({ siteTemplate: { findFirst: async () => ({ id: 'h' }), findUnique: async () => ({ id: 'h', ...HOGAZA, estructura: estr, estado: 'aprobada', sector: 'food' }) } }) as unknown as PrismaClient;
  const copy = { headline: 'IA', subheadline: '', about: '', services: [], callToAction: '' };

  it('a una panadería, el contenido de la landing y sin llamar a la IA', async () => {
    const r = await designForDraft(con(estructura), { copy, themeKey: 'food-1', businessName: 'Panadería X', primaryType: 'bakery', city: 'Telde', templateId: 'h' });
    expect(r?.content.datos.titular).toMatch(/^Tu pan sale del horno/);
    expect(r?.content.paginas[0].secciones.map((s) => s.tipo)).toEqual(['portada', 'garantias', 'bloque', 'servicios', 'sobre', 'proceso', 'opiniones', 'contacto']);
    expect(expand).not.toHaveBeenCalled();
  });

  it('a un bar, no se le pone ni eligiéndola a mano', async () => {
    expect(await designForDraft(con(estructura), { copy, themeKey: 'food-1', businessName: 'Bar Pepe', primaryType: 'bar', city: null, templateId: 'h' })).toBeNull();
  });
});
