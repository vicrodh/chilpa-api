/**
 * Public playlists from Spotify and Tidal, and Tidal's tracks and albums,
 * read with Chilpa's own applications through the client-credentials flow:
 * no user account.
 *
 * QBZ's worker also handed the application's access token to anyone who
 * asked (/spotify/token, /tidal/token). This one never does: the client asks
 * for a playlist and gets the playlist.
 */

import type { Env } from './index';
import { json } from './utils';

interface Service {
  tokenUrl: string;
  api: string;
  accept: string;
  credentials(env: Env): [string, string] | null;
}

const SPOTIFY: Service = {
  tokenUrl: 'https://accounts.spotify.com/api/token',
  api: 'https://api.spotify.com/v1',
  accept: 'application/json',
  credentials: env => pair(env.SPOTIFY_CLIENT_ID, env.SPOTIFY_CLIENT_SECRET)
};

const TIDAL: Service = {
  tokenUrl: 'https://auth.tidal.com/v1/oauth2/token',
  api: 'https://openapi.tidal.com/v2',
  accept: 'application/vnd.api+json',
  credentials: env => pair(env.TIDAL_CLIENT_ID, env.TIDAL_CLIENT_SECRET)
};

function pair(id?: string, secret?: string): [string, string] | null {
  return id && secret ? [id, secret] : null;
}

/** Access tokens per service, kept by the isolate until a minute before they expire. */
const tokens = new Map<Service, { token: string; expiresAt: number }>();

async function accessToken(service: Service, id: string, secret: string): Promise<string | null> {
  const cached = tokens.get(service);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.token;
  }
  const reply = await fetch(service.tokenUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${btoa(`${id}:${secret}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  if (!reply.ok) {
    console.error(`Token refused by ${service.tokenUrl}: ${reply.status}`);
    return null;
  }
  const { access_token, expires_in } = await reply.json() as { access_token: string; expires_in: number };
  tokens.set(service, { token: access_token, expiresAt: Date.now() + (expires_in - 60) * 1000 });
  return access_token;
}

/** Where a route goes in the service's API, and which query parameters go with it. */
export interface Target {
  path: string;
  passed: string[];
}

/** Tidal's batch read takes at most 20 ids. */
const TIDAL_BATCH = 20;

/**
 * Routes, GET:
 * - /spotify/playlist/<id>           and /spotify/playlist/<id>/tracks?offset=&limit=
 * - /tidal/playlist/<uuid>?countryCode=  and /tidal/playlist/<uuid>/items?countryCode=&page[cursor]=
 * - /tidal/tracks?filter[id]=<id,...>&include=&countryCode=  (up to 20 ids)
 * - /tidal/track/<id>?include=&countryCode=  and /tidal/album/<id>?include=&countryCode=
 * Anything else is null, a 404. A batch without ids, or with more than the
 * service reads at once, is null too.
 */
export function routeOf(provider: 'spotify' | 'tidal', route: string, query: URLSearchParams): Target | null {
  if (provider === 'spotify') {
    const match = route.match(/^playlist\/([A-Za-z0-9]{1,64})(\/tracks)?$/);
    return match ? { path: `/playlists/${match[1]}${match[2] || ''}`, passed: ['offset', 'limit', 'market', 'fields'] } : null;
  }
  const passed = ['countryCode', 'include', 'page[cursor]', 'locale'];
  const playlist = route.match(/^playlist\/([0-9a-f-]{36})(\/items)?$/i);
  if (playlist) {
    return { path: `/playlists/${playlist[1]}${playlist[2] ? '/relationships/items' : ''}`, passed };
  }
  const one = route.match(/^(track|album)\/([0-9]{1,20})$/);
  if (one) {
    return { path: `/${one[1]}s/${one[2]}`, passed };
  }
  if (route === 'tracks') {
    const ids = (query.get('filter[id]') || '').split(',');
    if (ids.length > TIDAL_BATCH || !ids.every(id => /^[0-9]{1,20}$/.test(id))) {
      return null;
    }
    return { path: '/tracks', passed: [...passed, 'filter[id]'] };
  }
  return null;
}

/** The answer is the service's, as it came. */
export async function handlePlaylists(request: Request, env: Env, provider: 'spotify' | 'tidal', route: string): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const found = routeOf(provider, route, query);
  if (!found) {
    return json({ error: 'Not found' }, 404);
  }
  const { path, passed } = found;

  const service = provider === 'spotify' ? SPOTIFY : TIDAL;
  const credentials = service.credentials(env);
  if (!credentials) {
    return json({ error: `${provider === 'spotify' ? 'Spotify' : 'Tidal'} is not configured` }, 503);
  }
  const token = await accessToken(service, ...credentials);
  if (!token) {
    return json({ error: 'The service refused the application credentials' }, 502);
  }

  const target = new URL(service.api + path);
  for (const name of passed) {
    const value = query.get(name);
    if (value !== null) {
      target.searchParams.set(name, value);
    }
  }
  const reply = await fetch(target, {
    headers: { 'Authorization': `Bearer ${token}`, 'Accept': service.accept }
  });
  return new Response(reply.body, {
    status: reply.status,
    headers: { 'Content-Type': reply.headers.get('Content-Type') || 'application/json' }
  });
}
