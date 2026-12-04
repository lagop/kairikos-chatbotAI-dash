// =============================================================================
// embed.v2.js — el enlace de reservas se puede pulsar (citas, fase 0,
// 04/12/2026).
//
// Cuando el bot ofrece el enlace de reservas del negocio, el SERVIDOR lo pega
// al final del texto y lo manda también aparte en data.bookingLink. El widget
// convierte en <a> esa URL exacta y ninguna otra, con o sin data-links, y la
// abre en otra pestaña. Lo que importa comprobar es lo que NO se enlaza: una
// URL que escribió el modelo, una que no es https, la de una respuesta que no
// es del motor.
//
// Mismo enfoque que widget-embed-v2-contact.test.ts: el script se ejecuta de
// verdad en node:vm con un DOM mínimo hecho aquí. Si el widget empieza a usar
// una API del DOM que FakeNode no tiene, falla con un TypeError: añádela aquí.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import path from 'node:path';

const SOURCE = readFileSync(path.resolve(__dirname, '../../public/widget/embed.v2.js'), 'utf8');
const LINK = 'https://cal.com/clinica-orly';

type Listener = (event: Record<string, unknown>) => void;

class FakeNode {
  tagName: string;
  attributes = new Map<string, string>();
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  listeners: Record<string, Listener[]> = {};
  style: Record<string, unknown> = { setProperty: () => {} };
  classList = { add: () => {}, remove: () => {}, contains: () => false };
  value = '';
  checked = false;
  disabled = false;
  scrollTop = 0;
  scrollHeight = 0;
  private text = '';

  constructor(
    tag: string,
    private doc: { activeElement: FakeNode | null; shadows: FakeNode[] },
  ) {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: unknown) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  appendChild(child: FakeNode) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeNode) {
    this.children = this.children.filter((c) => c !== child);
    child.parent = null;
    return child;
  }
  remove() {
    this.parent?.removeChild(this);
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this.children = [];
    this.text = String(value);
  }
  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] ??= []).push(fn);
  }
  dispatch(type: string, extra: Record<string, unknown> = {}) {
    for (const fn of this.listeners[type] ?? []) fn({ preventDefault() {}, stopPropagation() {}, ...extra });
  }
  attachShadow() {
    const shadow = new FakeNode('#shadow', this.doc);
    this.doc.shadows.push(shadow);
    return shadow;
  }
  focus() {
    this.doc.activeElement = this;
  }
}

function all(root: FakeNode, pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
  if (pred(root)) out.push(root);
  for (const c of root.children) all(c, pred, out);
  return out;
}

const hasClass = (name: string) => (n: FakeNode) => (n.getAttribute('class') ?? '').split(' ').includes(name);

async function flush() {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
}

interface Run {
  /** Lo que devuelve el servidor en `data` al mensaje del visitante. */
  data?: Record<string, unknown>;
  attrs?: Record<string, string>;
  /** sessionStorage compartido entre cargas (para probar la restauración). */
  storage?: Map<string, string>;
  /** false: solo carga el script, sin mandar mensaje. */
  send?: boolean;
}

/** Arranca el widget, manda un mensaje y devuelve el último mensaje del bot. */
async function run({ data, attrs = {}, storage = new Map(), send = true }: Run) {
  const doc = { activeElement: null as FakeNode | null, shadows: [] as FakeNode[] };
  const make = (tag: string) => new FakeNode(tag, doc);
  const events: Array<{ type: string; detail: unknown }> = [];

  const config = {
    businessName: 'Clínica Orly',
    welcomeMessage: '¡Hola!',
    farewellMessage: null,
    suggestedPrompts: [],
    primaryColor: '#0E6B5E',
    position: 'bottom-right',
    chatEndpoint: 'https://portal.example/api/public/channels/web/message',
    sensitiveDataNotice: null,
    privacy: null,
  };

  const ctx: Record<string, unknown> = {
    document: {
      readyState: 'complete',
      currentScript: {
        src: 'https://portal.example/widget/embed.v2.js',
        getAttribute: (name: string) => ({ 'data-space-token': 'wgt_test', ...attrs })[name] ?? null,
      },
      createElement: make,
      createElementNS: (_ns: string, tag: string) => make(tag),
      createTextNode: (text: string) => {
        const node = make('#text');
        node.textContent = text;
        return node;
      },
      body: make('body'),
      get activeElement() {
        return doc.activeElement;
      },
    },
    location: { href: 'https://www.clinica.example/tratamientos', origin: 'https://www.clinica.example' },
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    CustomEvent: class {
      constructor(
        public type: string,
        public init: { detail: unknown },
      ) {}
    },
    dispatchEvent: (e: { type: string; init: { detail: unknown } }) => events.push({ type: e.type, detail: e.init.detail }),
    fetch: (url: string) => {
      if (url.includes('/config?')) return Promise.resolve({ ok: true, json: async () => config });
      return Promise.resolve({ json: async () => ({ success: true, data }) });
    },
    setTimeout,
    URL,
    console,
  };
  ctx.window = ctx;
  new Script(SOURCE, { filename: 'embed.v2.js' }).runInNewContext(ctx);
  await flush();

  if (send) {
    (ctx.KairikosChat as { open: (o: unknown) => void }).open({ message: 'Quiero pedir cita' });
    await flush();
  }

  const shadow = doc.shadows[0];
  expect(shadow, 'el widget no se pintó').toBeDefined();
  const botMessages = all(shadow, hasClass('kw-msg-bot'));
  const last = botMessages[botMessages.length - 1];
  const links = last ? all(last, (n) => n.tagName === 'A') : [];
  return { last, links, events, botMessages };
}

const portal = (reply: string, extra: Record<string, unknown> = {}) => ({ mode: 'portal', reply, ...extra });

describe('embed.v2.js — enlace de reservas', () => {
  it('la URL que manda el servidor aparte se pinta como enlace a otra pestaña, sin data-links', async () => {
    const r = await run({ data: portal(`Puedes reservar tú mismo aquí:\n\n${LINK}`, { bookingLink: LINK }) });

    expect(r.links).toHaveLength(1);
    const a = r.links[0];
    expect(a.getAttribute('href')).toBe(LINK);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.textContent).toBe(LINK);
    // El texto se lee igual que antes: solo cambia que la URL se puede pulsar.
    expect(r.last.textContent).toBe(`Puedes reservar tú mismo aquí:\n\n${LINK}`);
  });

  it('al pulsarlo, el evento lleva solo el destino', async () => {
    const r = await run({ data: portal(`Reserva aquí:\n\n${LINK}`, { bookingLink: LINK }) });
    r.links[0].dispatch('click');
    expect(r.events.filter((e) => e.type === 'kairikos:chat_link')).toEqual([
      { type: 'kairikos:chat_link', detail: { href: LINK } },
    ]);
  });

  it('sin bookingLink, una URL de otro dominio en el texto sigue siendo texto (como siempre)', async () => {
    const r = await run({ data: portal(`Reserva aquí:\n\n${LINK}`) });
    expect(r.links).toHaveLength(0);
    expect(r.last.textContent).toBe(`Reserva aquí:\n\n${LINK}`);
  });

  it('solo se enlaza ESA URL: otra que escriba el modelo se queda como texto', async () => {
    const r = await run({
      data: portal(`O mira https://phishing.example/cita\n\n${LINK}`, { bookingLink: LINK }),
    });
    expect(r.links.map((a) => a.getAttribute('href'))).toEqual([LINK]);
    expect(r.last.textContent).toBe(`O mira https://phishing.example/cita\n\n${LINK}`);
  });

  it('si la URL no aparece en el texto, no se añade ningún enlace', async () => {
    const r = await run({ data: portal('Te paso con el equipo.', { bookingLink: LINK }) });
    expect(r.links).toHaveLength(0);
    expect(r.last.textContent).toBe('Te paso con el equipo.');
  });

  it('solo https: http, javascript: o data: no se enlazan aunque vengan en bookingLink', async () => {
    for (const bad of ['http://cal.com/x', 'javascript:alert(1)', 'data:text/html,hola', '//cal.com/x']) {
      const r = await run({ data: portal(`Reserva: ${bad}`, { bookingLink: bad }) });
      expect(r.links, bad).toHaveLength(0);
      expect(r.last.textContent, bad).toBe(`Reserva: ${bad}`);
    }
  });

  it('en una respuesta que no es del motor (mode distinto de "portal") se ignora', async () => {
    const r = await run({ data: { mode: 'fallback', reply: LINK, bookingLink: LINK } });
    expect(r.links).toHaveLength(0);
  });

  it('con data-links="same-origin" conviven: el de reservas y la ruta de la propia web', async () => {
    const r = await run({
      attrs: { 'data-links': 'same-origin' },
      data: portal(`Precios en /tarifas o reserva:\n\n${LINK}`, { bookingLink: LINK }),
    });
    expect(r.links.map((a) => [a.getAttribute('href'), a.getAttribute('target')])).toEqual([
      ['https://www.clinica.example/tarifas', null],
      [LINK, '_blank'],
    ]);
  });

  it('sigue siendo un enlace al restaurar el hilo en la página siguiente', async () => {
    const storage = new Map<string, string>();
    const attrs = { 'data-links': 'same-origin' };
    await run({ attrs, storage, data: portal(`Reserva aquí:\n\n${LINK}`, { bookingLink: LINK }) });

    const stored = JSON.parse(storage.get('kairikos-chat-v2:wgt_test')!);
    expect(stored.messages[stored.messages.length - 1]).toEqual({
      role: 'bot',
      text: `Reserva aquí:\n\n${LINK}`,
      link: LINK,
    });

    const next = await run({ attrs, storage, send: false });
    expect(next.links.map((a) => a.getAttribute('href'))).toEqual([LINK]);
  });

  it('los mensajes sin enlace se guardan como antes, sin la clave', async () => {
    const storage = new Map<string, string>();
    await run({ attrs: { 'data-links': 'same-origin' }, storage, data: portal('Claro, dime.') });
    const stored = JSON.parse(storage.get('kairikos-chat-v2:wgt_test')!);
    for (const m of stored.messages) expect(m).not.toHaveProperty('link');
  });
});
