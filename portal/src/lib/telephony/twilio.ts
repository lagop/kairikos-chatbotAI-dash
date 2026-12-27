import 'server-only';
import { logError } from '../observability';
import { resolveActiveTwilioCredentials, type TwilioCredentials } from '../twilio-credentials';
import type {
  AvailableNumber,
  ProvisionNumberOptions,
  ProvisionedNumber,
  SearchNumbersOptions,
  SendSmsOptions,
  SentSms,
  TelephonyProvider,
  TelephonyResult,
} from './types';
import { fetchApi, requestMayHaveArrived } from '../outbound-fetch';

// =============================================================================
// WP-XX — Twilio implementation of TelephonyProvider.
//
// fetch-direct, no SDK — same convention as meta-business.ts and
// google-business.ts. Twilio's REST API is form-encoded and Basic-authed;
// pulling in the SDK for three endpoints would add a dependency whose
// main value (TwiML builders, helper types) we don't need here.
//
// Spanish numbering has a regulatory requirement: Twilio will reject
// provisioning without a Bundle (and usually an Address) proving who the
// service provider is. That registration is done ONCE, by us, in the
// Twilio console — never per client. resolveActiveTwilioCredentials()
// carries those ids into the provisioning call (DB-first, falling back
// to TWILIO_BUNDLE_SID/TWILIO_ADDRESS_SID — see twilio-credentials.ts).
//
// UNVERIFIED AGAINST A REAL TWILIO ACCOUNT at the time of writing — the
// endpoint shapes follow Twilio's documented, long-stable 2010-04-01 API,
// but the first real provisioning call is the actual test this code
// hasn't had. Same caveat meta-business.ts carries, and for the same
// reason: no credentials reachable from this environment.
// =============================================================================

const API_BASE = 'https://api.twilio.com/2010-04-01';

/** DB-first, TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN-env-fallback — see
 *  twilio-credentials.ts's resolveActiveTwilioCredentials(). */
export async function isTwilioConfigured(): Promise<boolean> {
  return (await resolveActiveTwilioCredentials()) !== null;
}

async function getCredentials(): Promise<TwilioCredentials> {
  const credentials = await resolveActiveTwilioCredentials();
  if (!credentials) {
    throw new Error('Twilio credentials not configured');
  }
  return credentials;
}

function authHeader(accountSid: string, authToken: string): string {
  return `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;
}

interface TwilioErrorBody {
  message?: string;
  code?: number;
}

/**
 * One request helper for all three endpoints. Never throws: every failure
 * — network, non-2xx, unparseable body — comes back as
 * `{ ok: false, error }`.
 *
 * Twilio's error `code` is preserved in the message because the numeric
 * code is what distinguishes "you can retry this" from "this will never
 * work": 21422 (number unavailable) means pick another candidate, while
 * 21649 (bundle required) means stop and fix the regulatory registration.
 */
async function twilioRequest<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  form?: Record<string, string>,
): Promise<TelephonyResult<T>> {
  let accountSid: string;
  let authToken: string;
  try {
    ({ accountSid, authToken } = await getCredentials());
  } catch {
    return { ok: false, error: 'twilio_not_configured' };
  }

  const url = `${API_BASE}/Accounts/${accountSid}${path}`;
  try {
    const res = await fetchApi(url, {
      method,
      headers: {
        Authorization: authHeader(accountSid, authToken),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });

    // DELETE returns 204 with an empty body on success.
    if (res.status === 204) {
      return { ok: true, data: null as T };
    }

    const json = (await res.json().catch(() => null)) as (T & TwilioErrorBody) | null;
    if (!res.ok) {
      const body = json as TwilioErrorBody | null;
      const detail = body?.message ?? `http_${res.status}`;
      return { ok: false, error: body?.code ? `${body.code}: ${detail}` : detail };
    }
    return { ok: true, data: json as T };
  } catch (err) {
    logError('telephony.twilio.request_failed', err, { path, method }, 'warn');
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'unknown error',
      ...(requestMayHaveArrived(err) ? { maybeSent: true as const } : {}),
    };
  }
}

interface TwilioAvailableNumbersResponse {
  available_phone_numbers?: Array<{
    phone_number?: string;
    iso_country?: string;
    locality?: string | null;
  }>;
}

interface TwilioMessageResponse {
  sid?: string;
}

interface TwilioIncomingNumberResponse {
  sid?: string;
  phone_number?: string;
  iso_country?: string;
}

// 21/12/2026 — Twilio solo admite el filtro AreaCode en EE. UU. y Canadá.
// Para España (928, 922…) hay que buscar con Contains, que encuentra el
// patrón en cualquier parte del número, y quedarse después con los que
// EMPIEZAN por el prefijo. Sin esto, pedir un 928 compraba cualquier número.
const AREA_CODE_COUNTRIES = new Set(['US', 'CA']);
const CALLING_CODE: Record<string, string> = { ES: '34' };

export function availableNumbersQuery(opts: SearchNumbersOptions): URLSearchParams {
  const params = new URLSearchParams();
  if (opts.limit) params.set('PageSize', String(opts.limit));
  if (opts.areaCode) {
    if (AREA_CODE_COUNTRIES.has(opts.countryCode)) params.set('AreaCode', opts.areaCode);
    else {
      params.set('Contains', `${opts.areaCode}*`);
      // Contains puede casar en mitad del número: se pide más y se filtra.
      params.set('PageSize', String(Math.max(opts.limit ?? 0, 50)));
    }
  }
  return params;
}

export function matchesAreaCode(e164: string, opts: SearchNumbersOptions): boolean {
  if (!opts.areaCode || AREA_CODE_COUNTRIES.has(opts.countryCode)) return true;
  const callingCode = CALLING_CODE[opts.countryCode];
  if (!callingCode) return true;
  return e164.startsWith(`+${callingCode}${opts.areaCode}`);
}

export const twilioProvider: TelephonyProvider = {
  name: 'twilio',

  async searchAvailableNumbers(opts: SearchNumbersOptions): Promise<TelephonyResult<AvailableNumber[]>> {
    const params = availableNumbersQuery(opts);
    const query = params.toString() ? `?${params.toString()}` : '';

    const result = await twilioRequest<TwilioAvailableNumbersResponse>(
      'GET',
      `/AvailablePhoneNumbers/${encodeURIComponent(opts.countryCode)}/Local.json${query}`,
    );
    if (!result.ok) return result;

    const numbers = (result.data.available_phone_numbers ?? [])
      .filter((n): n is { phone_number: string; iso_country?: string; locality?: string | null } =>
        typeof n.phone_number === 'string',
      )
      .filter((n) => matchesAreaCode(n.phone_number, opts))
      .map((n) => ({
        e164: n.phone_number,
        countryCode: n.iso_country ?? opts.countryCode,
        locality: n.locality ?? null,
      }));
    return { ok: true, data: numbers };
  },

  async provisionNumber(opts: ProvisionNumberOptions): Promise<TelephonyResult<ProvisionedNumber>> {
    const form: Record<string, string> = { PhoneNumber: opts.e164 };
    if (opts.voiceWebhookUrl) {
      form.VoiceUrl = opts.voiceWebhookUrl;
      form.VoiceMethod = 'POST';
    }
    if (opts.friendlyName) form.FriendlyName = opts.friendlyName;
    // Spanish (and most EU) numbering: Twilio rejects the purchase without
    // the service provider's regulatory bundle. Registered once by us, not
    // per client — see this module's header. DB-first, env-fallback, same
    // resolver as the account credentials (cached, so this second call is
    // a cache hit in practice).
    const regulatory = await resolveActiveTwilioCredentials();
    if (regulatory?.bundleSid) form.BundleSid = regulatory.bundleSid;
    if (regulatory?.addressSid) form.AddressSid = regulatory.addressSid;

    const result = await twilioRequest<TwilioIncomingNumberResponse>('POST', '/IncomingPhoneNumbers.json', form);
    if (!result.ok) return result;

    const { sid, phone_number: phoneNumber, iso_country: isoCountry } = result.data;
    if (!sid || !phoneNumber) {
      return { ok: false, error: 'twilio_response_missing_sid_or_number' };
    }
    return {
      ok: true,
      data: { providerSid: sid, e164: phoneNumber, countryCode: isoCountry ?? 'ES' },
    };
  },

  async releaseNumber(providerSid: string): Promise<TelephonyResult<null>> {
    const result = await twilioRequest<null>('DELETE', `/IncomingPhoneNumbers/${encodeURIComponent(providerSid)}.json`);
    if (result.ok) return { ok: true, data: null };
    // Releasing something already gone is success, not failure — the
    // contract in types.ts promises idempotency because callers retry
    // this after partial failures. Twilio answers 404 for an unknown SID.
    if (result.error.startsWith('20404') || result.error === 'http_404') {
      return { ok: true, data: null };
    }
    return result;
  },

  async sendSms(opts: SendSmsOptions): Promise<TelephonyResult<SentSms>> {
    const result = await twilioRequest<TwilioMessageResponse>('POST', '/Messages.json', {
      To: opts.to,
      From: opts.from,
      Body: opts.body,
    });
    if (!result.ok) return result;
    if (!result.data?.sid) {
      // Twilio contestó 2xx: el SMS está aceptado aunque no sepamos su sid.
      return { ok: false, error: 'twilio_response_missing_message_sid', maybeSent: true };
    }
    return { ok: true, data: { providerSid: result.data.sid } };
  },
};
