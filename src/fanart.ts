/**
 * fanart.tv: the wide pictures and the portraits of an artist, by
 * MusicBrainz id.
 *
 * Every call carries the application's project key, which cannot ship inside
 * a program anyone can read. Chilpa asks `/fanart/music/<id>` and gets back
 * only the lists of backgrounds and portraits; the pictures themselves are read from
 * fanart.tv's own addresses.
 *
 * An answer is kept at the edge, so an artist many people open costs one
 * call. "None" is kept too, for less time.
 */

import type { Env } from './index';
import { json } from './utils';

const API = 'https://webservice.fanart.tv/v3.2/music/';
const USER_AGENT = 'ChilpaAPIProxy/1.6 +https://chilpa.app';
const ROUTE = /^music\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const TIMEOUT_MS = 10_000;
const MOST_BYTES = 2 * 1024 * 1024;
const MOST_PICTURES = 20;
const DAY_S = 86_400;

interface Picture { id: string; url: string; likes: number }

/** The artist's pictures of one kind, the most liked first; only fanart.tv's own https addresses. */
export function pictures(answer: unknown, kind: 'artistbackground' | 'artistthumb'): Picture[] {
  const listed = answer && typeof answer === 'object' ? (answer as Record<string, unknown>)[kind] : undefined;
  if (!Array.isArray(listed)) return [];
  const found: Picture[] = [];
  for (const entry of listed) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, url, likes } = entry as Record<string, unknown>;
    if (typeof url !== 'string') continue;
    let address: URL;
    try { address = new URL(url); } catch { continue; }
    if (address.hostname !== 'fanart.tv' && !address.hostname.endsWith('.fanart.tv')) continue;
    address.protocol = 'https:';
    found.push({ id: String(id ?? ''), url: address.toString(), likes: Number(likes) || 0 });
  }
  return found.sort((a, b) => b.likes - a.likes).slice(0, MOST_PICTURES);
}

/** The body as text, or null past the limit. */
async function bounded(reply: Response): Promise<string | null> {
  if (!reply.body) return '';
  const reader = reply.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MOST_BYTES) { await reader.cancel(); return null; }
    text += decoder.decode(value, { stream: true });
  }
}

function answer(backgrounds: Picture[], portraits: Picture[]): Response {
  return json({ backgrounds, portraits }, 200, { 'Cache-Control': `public, max-age=${backgrounds.length || portraits.length ? 7 * DAY_S : DAY_S}` });
}

export async function handleFanart(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method !== 'GET') {
    return json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
  }
  const id = ROUTE.exec(path)?.[1];
  if (!id) {
    return json({ error: 'Not found' }, 404);
  }
  const key = env.FANARTTV_PROJECT_API_KEY;
  if (!key) {
    return json({ error: 'fanart.tv is not configured' }, 503);
  }

  const store = typeof caches === 'undefined' ? undefined : caches.default;
  // The number goes up when the answer gains a list: one kept before lacks it.
  const kept = new Request(`https://api.chilpa.app/fanart/music/${id}?answer=2`);
  const known = await store?.match(kept);
  if (known) return new Response(known.body, known);

  const target = new URL(id, API);
  target.searchParams.set('api_key', key);
  let status: number;
  let text: string | null;
  try {
    const reply = await fetch(target, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = reply.status;
    text = await bounded(reply);
  } catch {
    // The error can quote the address, and the address carries the key.
    console.error('fanart.tv unreachable');
    return json({ error: 'fanart.tv did not answer' }, 502);
  }
  let told = answer([], []);
  if (status === 200 && text !== null) {
    try { const sent: unknown = JSON.parse(text); told = answer(pictures(sent, 'artistbackground'), pictures(sent, 'artistthumb')); } catch { return json({ error: 'fanart.tv sent something unreadable' }, 502); }
  } else if (status !== 404) {
    console.error('fanart.tv answered', status);
    return json({ error: 'fanart.tv refused the request' }, status === 429 ? 429 : 502);
  }
  await store?.put(kept, told.clone());
  return told;
}
