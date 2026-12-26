// =============================================================================
// 15/12/2026 — src/lib/pixabay.ts: la búsqueda de fotos para la imagen
// destacada del SEO. Sin red: fetch y la clave guardada están simulados.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  fetch: vi.fn(),
  resolveIntegrationSecret: vi.fn(),
}));

vi.stubGlobal('fetch', mockState.fetch);

vi.mock('@/lib/integration-credentials', () => ({
  resolveIntegrationSecret: (...a: unknown[]) => mockState.resolveIntegrationSecret(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  downloadPixabayImage,
  fetchPixabayImageById,
  parsePixabayResponse,
  searchPixabayImages,
} from '@/lib/pixabay';

function hit(overrides: Record<string, unknown> = {}) {
  return {
    id: 195893,
    pageURL: 'https://pixabay.com/photos/electrician-work-195893/',
    previewURL: 'https://cdn.pixabay.com/photo/2013/10/15/09/12/electrician-195893_150.jpg',
    largeImageURL: 'https://pixabay.com/get/abc_1280.jpg',
    user: 'Fotógrafa',
    tags: 'electrician, work, cable',
    ...overrides,
  };
}

beforeEach(() => {
  mockState.fetch.mockReset();
  mockState.resolveIntegrationSecret.mockReset().mockResolvedValue('clave-de-prueba-pixabay');
});

describe('parsePixabayResponse', () => {
  it('se queda con lo necesario de cada foto', () => {
    expect(parsePixabayResponse({ hits: [hit()] })).toEqual([
      {
        pixabayId: 195893,
        pageUrl: 'https://pixabay.com/photos/electrician-work-195893/',
        previewUrl: 'https://cdn.pixabay.com/photo/2013/10/15/09/12/electrician-195893_150.jpg',
        largeImageUrl: 'https://pixabay.com/get/abc_1280.jpg',
        author: 'Fotógrafa',
        tags: 'electrician, work, cable',
      },
    ]);
  });

  it('descarta las que apuntan fuera de Pixabay o no traen id', () => {
    const hits = [
      hit({ largeImageURL: 'https://evil.example/x.jpg' }),
      hit({ previewURL: 'http://cdn.pixabay.com/x.jpg' }),
      hit({ id: undefined }),
      hit({ pageURL: 'https://pixabay.com.evil.example/x' }),
      hit({ id: 7 }),
    ];
    expect(parsePixabayResponse({ hits }).map((h) => h.pixabayId)).toEqual([7]);
  });

  it('respuesta rara → lista vacía, nunca lanza', () => {
    expect(parsePixabayResponse(null)).toEqual([]);
    expect(parsePixabayResponse({ hits: 'no' })).toEqual([]);
    expect(parsePixabayResponse({ hits: [null, 3] })).toEqual([]);
  });

  it('sin autor, el crédito va a Pixabay', () => {
    expect(parsePixabayResponse({ hits: [hit({ user: '  ' })] })[0].author).toBe('Pixabay');
  });
});

describe('searchPixabayImages', () => {
  it('sin clave guardada no llama a nadie y devuelve skipped', async () => {
    mockState.resolveIntegrationSecret.mockResolvedValue(null);
    expect(await searchPixabayImages('electrician', 'en')).toEqual({ ok: true, skipped: true, reason: 'no_api_key' });
    expect(mockState.fetch).not.toHaveBeenCalled();
  });

  it('pide fotos horizontales, grandes y con búsqueda segura', async () => {
    mockState.fetch.mockResolvedValue({ ok: true, json: async () => ({ hits: [hit()] }) });
    const result = await searchPixabayImages('  electrician phone  ', 'en');

    expect(result).toMatchObject({ ok: true, hits: [{ pixabayId: 195893 }] });
    const url = mockState.fetch.mock.calls[0][0] as URL;
    expect(url.origin + url.pathname).toBe('https://pixabay.com/api/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      key: 'clave-de-prueba-pixabay',
      q: 'electrician phone',
      lang: 'en',
      image_type: 'photo',
      orientation: 'horizontal',
      safesearch: 'true',
      min_width: '1200',
      per_page: '6',
    });
  });

  it('un error de Pixabay no lleva la clave en el mensaje', async () => {
    mockState.fetch.mockResolvedValue({ ok: false, status: 400, text: async () => '[ERROR 400] Invalid or missing API key' });
    const result = await searchPixabayImages('x y', 'es');
    expect(result).toEqual({ ok: false, error: 'pixabay_error:400:[ERROR 400] Invalid or missing API key' });
    expect(JSON.stringify(result)).not.toContain('clave-de-prueba-pixabay');
  });

  it('un fallo de red se devuelve, no se lanza', async () => {
    mockState.fetch.mockRejectedValue(new Error('ECONNRESET'));
    expect(await searchPixabayImages('x y', 'es')).toEqual({ ok: false, error: 'ECONNRESET' });
  });

  it('una consulta vacía no gasta petición', async () => {
    expect(await searchPixabayImages('   ', 'es')).toEqual({ ok: true, hits: [] });
    expect(mockState.fetch).not.toHaveBeenCalled();
  });
});

describe('fetchPixabayImageById', () => {
  it('pide la foto por su id para tener direcciones que no hayan caducado', async () => {
    mockState.fetch.mockResolvedValue({ ok: true, json: async () => ({ hits: [hit()] }) });
    await fetchPixabayImageById(195893);
    const url = mockState.fetch.mock.calls[0][0] as URL;
    expect(url.searchParams.get('id')).toBe('195893');
    expect(url.searchParams.get('q')).toBeNull();
  });
});

describe('downloadPixabayImage', () => {
  function imageResponse(contentType: string, bytes = Buffer.from('jpegdata'), length?: string) {
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': contentType, ...(length ? { 'content-length': length } : {}) }),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    };
  }

  it('descarga la foto y devuelve sus bytes y su tipo', async () => {
    mockState.fetch.mockResolvedValue(imageResponse('image/jpeg; charset=binary'));
    const result = await downloadPixabayImage('https://pixabay.com/get/abc_1280.jpg');
    expect(result).toEqual({ ok: true, content: Buffer.from('jpegdata'), contentType: 'image/jpeg' });
  });

  it('nunca descarga de fuera de Pixabay', async () => {
    expect(await downloadPixabayImage('https://169.254.169.254/latest')).toEqual({ ok: false, error: 'not_a_pixabay_url' });
    expect(mockState.fetch).not.toHaveBeenCalled();
  });

  it('rechaza lo que no es una imagen', async () => {
    mockState.fetch.mockResolvedValue(imageResponse('text/html'));
    expect(await downloadPixabayImage('https://pixabay.com/get/x.jpg')).toEqual({
      ok: false,
      error: 'unexpected_content_type:text/html',
    });
  });

  it('rechaza una imagen anunciada de más de 5 MB sin leerla', async () => {
    mockState.fetch.mockResolvedValue(imageResponse('image/jpeg', Buffer.from('x'), String(6 * 1024 * 1024)));
    expect(await downloadPixabayImage('https://pixabay.com/get/x.jpg')).toEqual({ ok: false, error: 'image_too_large' });
  });
});

describe('downloadPixabayImage — 429 de Pixabay (15/12/2026)', () => {
  function res(status: number) {
    return {
      ok: status === 200,
      status,
      headers: new Headers({ 'content-type': 'image/jpeg' }),
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    };
  }

  it('reintenta tras esperar y se queda con la descarga buena', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    mockState.fetch.mockResolvedValueOnce(res(429)).mockResolvedValueOnce(res(200));

    const result = await downloadPixabayImage('https://pixabay.com/get/x.jpg', { retryDelaysMs: [5, 15], sleep });

    expect(result).toMatchObject({ ok: true, contentType: 'image/jpeg' });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(5);
  });

  it('si sigue limitado tras todos los reintentos, devuelve el 429', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    mockState.fetch.mockResolvedValue(res(429));

    expect(await downloadPixabayImage('https://pixabay.com/get/x.jpg', { retryDelaysMs: [5, 15], sleep })).toEqual({
      ok: false,
      error: 'download_failed:429',
    });
    expect(mockState.fetch).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([5, 15]);
  });

  it('otro error no se reintenta', async () => {
    const sleep = vi.fn();
    mockState.fetch.mockResolvedValue(res(404));
    expect(await downloadPixabayImage('https://pixabay.com/get/x.jpg', { retryDelaysMs: [5, 15], sleep })).toEqual({
      ok: false,
      error: 'download_failed:404',
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(mockState.fetch).toHaveBeenCalledTimes(1);
  });
});
