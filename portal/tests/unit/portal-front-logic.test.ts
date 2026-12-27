import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorText, GENERIC_ERROR_TEXT, NETWORK_ERROR_TEXT } from '@/lib/error-text';
import { isWizardStepDone, wizardStepState } from '@/lib/wizard-step-state';
import { createDebouncedSave } from '@/lib/debounced-save';
import { chatbotLaunchLine } from '@/lib/chatbot-status-copy';
import { portalProductName, productHomeHref } from '@/lib/product-home';
import { intakeRedirectPath } from '@/lib/intake-redirect';
import { trapTarget } from '@/lib/focus-trap';
import { themeFromAttribute } from '@/lib/theme';
import { milestoneLabel } from '@/lib/onboarding-milestones';
import { PRODUCT_CODES } from '@/lib/catalogs';

// La lógica que sostiene las pantallas del portal, sacada de los componentes
// para poder probarla sin DOM (auditoría previa al lanzamiento, 26/12/2026).

describe('errorText', () => {
  it('nunca enseña un código ni lo que devuelva el servidor sin traducir', () => {
    for (const raw of ['codigo_nuevo', 'Internal Server Error', undefined, null, { a: 1 }, 'constructor', 'toString']) {
      expect(errorText(raw)).toBe(GENERIC_ERROR_TEXT);
    }
  });

  it('traduce los conocidos y respeta el texto alternativo', () => {
    expect(errorText('unauthorized')).toContain('sesión ha caducado');
    expect(errorText('network_error')).toBe(NETWORK_ERROR_TEXT);
    expect(errorText('raro', 'Otra cosa')).toBe('Otra cosa');
  });
});

describe('wizardStepState', () => {
  const step = (status: string | null) => wizardStepState({ visible: true, autoConfigured: false, status });

  it('solo lo enviado o aprobado cuenta como hecho', () => {
    expect(['approved', 'submitted'].map((s) => isWizardStepDone(step(s)))).toEqual([true, true]);
    expect(['draft', 'needs_revision', 'rejected', 'algo_nuevo', null].some((s) => isWizardStepDone(step(s)))).toBe(false);
  });

  it('un paso devuelto pide corregirlo', () => {
    expect(step('needs_revision')).toBe('changes_requested');
  });

  it('sin nada guardado u oculto por la tarifa está vacío', () => {
    expect(wizardStepState({ visible: true, autoConfigured: true, status: 'approved' })).toBe('empty');
    expect(wizardStepState({ visible: false, autoConfigured: false, status: 'approved' })).toBe('empty');
  });
});

describe('createDebouncedSave', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('guarda una vez, con el último valor', () => {
    const save = vi.fn();
    const d = createDebouncedSave(save, 800);
    d.schedule('a');
    vi.advanceTimersByTime(500);
    d.schedule('b');
    vi.advanceTimersByTime(800);
    expect(save.mock.calls).toEqual([['b', 'timer']]);
  });

  it('flush adelanta lo pendiente y no lo repite', () => {
    const save = vi.fn();
    const d = createDebouncedSave(save, 800);
    d.schedule('a');
    d.flush();
    d.flush();
    vi.advanceTimersByTime(5000);
    expect(save.mock.calls).toEqual([['a', 'flush']]);
  });

  it('cancel olvida lo pendiente', () => {
    const save = vi.fn();
    const d = createDebouncedSave(save, 800);
    d.schedule('a');
    d.cancel();
    d.flush();
    vi.advanceTimersByTime(5000);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('chatbotLaunchLine', () => {
  const now = new Date('2026-12-26T12:00:00Z');

  it('no dice «En producción desde» si el estado no lo dice', () => {
    for (const status of ['in-progress', 'ready', 'go-live-pending'] as const) {
      expect(chatbotLaunchLine(status, '2026-10-03T09:00:00Z', now)).not.toContain('En producción');
    }
    expect(chatbotLaunchLine('live', '2026-10-03T09:00:00Z', now)).toBe('En producción desde el 03 de octubre de 2026');
  });

  it('una fecha futura es una previsión, y una ilegible no se enseña', () => {
    expect(chatbotLaunchLine('in-progress', '2027-01-10T09:00:00Z', now)).toContain('prevista para el 10 de enero');
    expect(chatbotLaunchLine('live', 'no-es-fecha', now)).not.toContain('Invalid');
  });
});

describe('nombres y rutas de producto', () => {
  it('todos los productos tienen nombre propio y una pantalla que existe', () => {
    const pages = ['/portal/status', '/portal/web', '/portal/leads', '/portal/seo', '/portal/resenas', '/portal/llamadas'];
    for (const code of PRODUCT_CODES) {
      expect(portalProductName(code)).not.toBe(code);
      expect(pages).toContain(productHomeHref(code));
    }
  });

  it('del nombre del catálogo solo queda el escalón', () => {
    expect(portalProductName('recall', 'Recuperación de llamadas — Equipo')).toBe('Llamadas perdidas — Equipo');
    expect(portalProductName('seo', 'SEO y contenido con IA')).toBe('SEO con IA');
    expect(portalProductName('nuevo', 'Algo nuevo')).toBe('Algo nuevo');
  });

  it('los hitos se nombran sin «T+N»', () => {
    for (const id of ['T+0', 'T+3', 'T+7', 'T+14']) expect(milestoneLabel(id)).not.toMatch(/T\+/);
  });
});

describe('intakeRedirectPath', () => {
  it('va siempre al chatbot y conserva socio, escalón y campaña', () => {
    expect(intakeRedirectPath(undefined)).toBe('/empezar?producto=chatbot');
    expect(intakeRedirectPath({ ref: 'SALTOKI-1', tier: ['pro', 'x'], utm_source: 'mail', producto: 'web', next: 'https://malo.example' })).toBe(
      '/empezar?producto=chatbot&ref=SALTOKI-1&tier=pro&utm_source=mail',
    );
  });

  it('un valor raro no se sale de su parámetro', () => {
    const url = new URL(intakeRedirectPath({ ref: 'a&producto=web#x' }), 'https://p.example');
    expect(url.pathname).toBe('/empezar');
    expect(url.searchParams.getAll('producto')).toEqual(['chatbot']);
  });
});

describe('trapTarget', () => {
  it('da la vuelta en los bordes y deja al navegador lo de en medio', () => {
    expect(trapTarget(3, 2, false)).toBe(0);
    expect(trapTarget(3, 0, true)).toBe(2);
    expect(trapTarget(3, 1, false)).toBeNull();
    expect(trapTarget(1, 0, false)).toBe(0);
  });

  it('recupera el foco que se había quedado fuera', () => {
    expect(trapTarget(3, -1, false)).toBe(0);
    expect(trapTarget(3, -1, true)).toBe(2);
    expect(trapTarget(0, -1, false)).toBeNull();
  });
});

describe('themeFromAttribute', () => {
  it('sin atributo es claro, diga lo que diga el sistema', () => {
    expect(themeFromAttribute(undefined)).toBe('light');
    expect(themeFromAttribute('dark')).toBe('dark');
  });
});
