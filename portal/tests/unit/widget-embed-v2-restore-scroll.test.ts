// =============================================================================
// embed.v2.js — al abrir el chat, el hilo se ve por el último mensaje
// (05/12/2026).
//
// Con data-links="same-origin" la conversación sobrevive al navegar: se
// guarda en sessionStorage y, en la página siguiente, se vuelve a pintar y se
// reabre el panel. El hilo se pintaba con el panel todavía oculto, y en un
// navegador un elemento oculto mide 0: el «bajar al final» de cada mensaje no
// hacía nada y el panel se abría en el PRIMER mensaje (visto en kairikos.com,
// tras pedir una cita en la portada y pasar al blog). Lo mismo al cerrarlo y
// reabrirlo a mano: un panel oculto pierde su scroll.
//
// Como widget-embed-v2-contact.test.ts, el script se ejecuta de verdad en
// node:vm con un DOM mínimo. Aquí ese DOM imita lo que importa: scrollHeight
// vale 0 mientras algún antepasado tiene `hidden`, y scrollTop no pasa del
// máximo (ni de 0 si está oculto).
// =============================================================================

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import path from 'node:path';

const SOURCE = readFileSync(path.resolve(__dirname, '../../public/widget/embed.v2.js'), 'utf8');

const LINE = 100; // alto de cada hijo del hilo
const VIEW = 300; // alto visible del hilo

class FakeNode {
  tagName: string;
  nodeType: number;
  attributes = new Map<string, string>();
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  listeners: Record<string, Array<(e: Record<string, unknown>) => void>> = {};
  style: Record<string, unknown> = { setProperty: () => {} };
  classList = { add: () => {}, remove: () => {}, contains: () => false };
  value = '';
  checked = false;
  disabled = false;
  private top = 0;
  private text = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.nodeType = tag === '#text' ? 3 : 1;
  }

  private get visible(): boolean {
    for (let n: FakeNode | null = this; n; n = n.parent) if (n.attributes.has('hidden')) return false;
    return true;
  }
  get scrollHeight() {
    return this.visible ? this.children.length * LINE : 0;
  }
  get clientHeight() {
    return this.visible ? VIEW : 0;
  }
  get scrollTop() {
    return this.top;
  }
  set scrollTop(value: number) {
    this.top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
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
  addEventListener(type: string, fn: (e: Record<string, unknown>) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  attachShadow() {
    const shadow = new FakeNode('#shadow');
    shadows.push(shadow);
    return shadow;
  }
  focus() {}
}

let shadows: FakeNode[] = [];

function all(root: FakeNode, pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
  if (pred(root)) out.push(root);
  for (const c of root.children) all(c, pred, out);
  return out;
}
const hasClass = (name: string) => (n: FakeNode) => (n.getAttribute('class') ?? '').split(' ').includes(name);

async function flush() {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
}

/** Arranca el widget con data-links="same-origin" y, si se da, un hilo
 *  guardado de la página anterior. */
async function boot(stored: Record<string, unknown> | null) {
  shadows = [];
  const storage = new Map<string, string>();
  if (stored) storage.set('kairikos-chat-v2:wgt_test', JSON.stringify(stored));
  const make = (tag: string) => new FakeNode(tag);
  const config = {
    businessName: 'Kairikos',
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
        getAttribute: (name: string) =>
          ({ 'data-space-token': 'wgt_test', 'data-links': 'same-origin' } as Record<string, string>)[name] ?? null,
      },
      createElement: make,
      createElementNS: (_ns: string, tag: string) => make(tag),
      createTextNode: (text: string) => {
        const node = make('#text');
        node.textContent = text;
        return node;
      },
      body: make('body'),
      activeElement: null,
    },
    location: { href: 'https://kairikos.example/blog/', origin: 'https://kairikos.example' },
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
    },
    fetch: (url: string) => {
      if (url.includes('/config?')) return Promise.resolve({ ok: true, json: async () => config });
      return Promise.resolve({ json: async () => ({ success: true, data: { mode: 'portal', reply: 'Vale.' } }) });
    },
    setTimeout,
    URL,
    console,
  };
  ctx.window = ctx;
  new Script(SOURCE, { filename: 'embed.v2.js' }).runInNewContext(ctx);
  await flush();

  const shadow = shadows[0];
  expect(shadow, 'el widget no se pintó').toBeDefined();
  const messages = all(shadow, hasClass('kw-messages'))[0];
  const win = all(shadow, hasClass('kw-window'))[0];
  expect(messages, 'no hay .kw-messages').toBeDefined();
  expect(win, 'no hay .kw-window').toBeDefined();
  const chat = ctx.KairikosChat as { open: () => void; close: () => void };
  const atBottom = () => messages.scrollHeight > VIEW && messages.scrollTop === messages.scrollHeight - VIEW;
  return { messages, win, chat, atBottom };
}

const THREAD = Array.from({ length: 8 }, (_, i) => ({
  role: i % 2 === 0 ? 'user' : 'bot',
  text: `mensaje ${i + 1}`,
}));

describe('embed.v2.js — el hilo se abre por el último mensaje', () => {
  it('al volver de otra página con el panel abierto, se ve el final del hilo', async () => {
    const w = await boot({ sessionId: 'web-prueba', messages: THREAD, open: true, contactAsked: false });
    expect(w.win.hasAttribute('hidden')).toBe(false);
    expect(w.messages.children.length).toBe(THREAD.length);
    expect(w.atBottom()).toBe(true);
  });

  it('al cerrarlo y reabrirlo a mano, también', async () => {
    const w = await boot({ sessionId: 'web-prueba', messages: THREAD, open: true, contactAsked: false });
    w.chat.close();
    await flush();
    expect(w.win.hasAttribute('hidden')).toBe(true);
    // Lo que hace el navegador con un elemento oculto.
    w.messages.scrollTop = 0;
    w.chat.open();
    await flush();
    expect(w.atBottom()).toBe(true);
  });

  it('con el hilo guardado pero el panel cerrado, no se abre solo', async () => {
    const w = await boot({ sessionId: 'web-prueba', messages: THREAD, open: false, contactAsked: false });
    expect(w.win.hasAttribute('hidden')).toBe(true);
    w.chat.open();
    await flush();
    expect(w.atBottom()).toBe(true);
  });
});
