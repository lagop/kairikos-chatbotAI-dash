// 21/12/2026 — Twilio solo filtra por AreaCode en EE. UU. y Canadá; en España
// hay que buscar con Contains y quedarse con los que empiezan por el prefijo.
import { describe, it, expect } from 'vitest';
import { availableNumbersQuery, matchesAreaCode } from '@/lib/telephony/twilio';

describe('búsqueda de números por prefijo en Twilio', () => {
  it('en España usa Contains, no AreaCode', () => {
    const q = availableNumbersQuery({ countryCode: 'ES', areaCode: '928', limit: 8 });
    expect(q.get('Contains')).toBe('928*');
    expect(q.has('AreaCode')).toBe(false);
    expect(q.get('PageSize')).toBe('50');
  });

  it('en EE. UU. sigue usando AreaCode', () => {
    const q = availableNumbersQuery({ countryCode: 'US', areaCode: '415' });
    expect(q.get('AreaCode')).toBe('415');
    expect(q.has('Contains')).toBe(false);
  });

  it('sin prefijo no filtra', () => {
    const q = availableNumbersQuery({ countryCode: 'ES' });
    expect(q.has('Contains')).toBe(false);
    expect(matchesAreaCode('+34922000000', { countryCode: 'ES' })).toBe(true);
  });

  it('en España solo vale un número que EMPIECE por el prefijo', () => {
    const opts = { countryCode: 'ES', areaCode: '928' };
    expect(matchesAreaCode('+34928123456', opts)).toBe(true);
    expect(matchesAreaCode('+34922928456', opts)).toBe(false);
    expect(matchesAreaCode('+34828123456', opts)).toBe(false);
  });
});
