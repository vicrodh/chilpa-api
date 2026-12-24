/**
 * fanart.tv: the wide pictures and the portraits of an artist, and the logos
 * of a record label, by MusicBrainz id.
 *
 * Every call carries the application's project key, which cannot ship inside
 * a program anyone can read. Chilpa asks `/fanart/music/<id>` and gets back
 * only the lists of backgrounds and portraits, or `/fanart/label/<id>` and
 * gets the logos; the pictures themselves are read from fanart.tv's own
 * addresses.
 *
 * An answer is kept at the edge, so an artist many people open costs one
 * call. "None" is kept too, for less time.
 */

import type { Env } from './index';
import { json } from './utils';

const API = 'https://webservice.fanart.tv/v3.2/music/';
const USER_AGENT = 'ChilpaAPIProxy/1.6 +https://chilpa.app';
const ROUTE = /^(music|label)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const TIMEOUT_MS = 10_000;
const MOST_BYTES = 2 * 1024 * 1024;
const MOST_PICTURES = 20;
const DAY_S = 86_400;

/** `colour` comes with a logo: "white" is one drawn for a dark ground. */
interface Picture { id: string; url: string; likes: number; colour?: string }

/** The pictures of one kind, the most liked first; only fanart.tv's own https addresses. */
export function pictures(answer: unknown, kind: 'artistbackground' | 'artistthumb' | 'musiclabel'): Picture[] {
  const listed = answer && typeof answer === 'object' ? (answer as Record<string, unknown>)[kind] : undefined;
  if (!Array.isArray(listed)) return [];
  const found: Picture[] = [];
  for (const entry of listed) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, url, likes, colour } = entry as Record<string, unknown>;
    if (typeof url !== 'string') continue;
    let address: URL;
    try { address = new URL(url); } catch { continue; }
    if (address.hostname !== 'fanart.tv' && !address.hostname.endsWith('.fanart.tv')) continue;
    address.protocol = 'https:';
    found.push({ id: String(id ?? ''), url: address.toString(), likes: Number(likes) || 0, ...(kind === 'musiclabel' ? { colour: String(colour ?? '').slice(0, 32) } : {}) });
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

/** What the application is told of what fanart.tv sent, or of nothing. */
function answer(kind: string, sent: unknown): Response {
  const lists: Record<string, Picture[]> = kind === 'label' ? { logos: pictures(sent, 'musiclabel') }
    : { backgrounds: pictures(sent, 'artistbackground'), portraits: pictures(sent, 'artistthumb') };
  const some = Object.values(lists).some((list) => list.length > 0);
  return json(lists, 200, { 'Cache-Control': `public, max-age=${some ? 7 * DAY_S : DAY_S}` });
}

export async function handleFanart(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method !== 'GET') {
    return json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
  }
  const [, kind, id] = ROUTE.exec(path) ?? [];
  if (!kind || !id) {
    return json({ error: 'Not found' }, 404);
  }
  const key = env.FANARTTV_PROJECT_API_KEY;
  if (!key) {
    return json({ error: 'fanart.tv is not configured' }, 503);
  }

  const store = typeof caches === 'undefined' ? undefined : caches.default;
  // The number goes up when the answer gains a list: one kept before lacks it.
  const kept = new Request(`https://api.chilpa.app/fanart/${kind}/${id}?answer=2`);
  const known = await store?.match(kept);
  if (known) return new Response(known.body, known);

  const target = new URL(kind === 'label' ? `labels/${id}` : id, API);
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
  let told = answer(kind, null);
  if (status === 200 && text !== null) {
    try { told = answer(kind, JSON.parse(text)); } catch { return json({ error: 'fanart.tv sent something unreadable' }, 502); }
  } else if (status !== 404) {
    console.error('fanart.tv answered', status);
    return json({ error: 'fanart.tv refused the request' }, status === 429 ? 429 : 502);
  }
  await store?.put(kept, told.clone());
  return told;
}
