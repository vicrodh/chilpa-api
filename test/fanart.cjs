const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { backgrounds, handleFanart } = require(path.join(process.env.CHILPA_PROXY_TEST_BUILD, 'fanart.js'));

const ID = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';
const env = { FANARTTV_PROJECT_API_KEY: 'project-key' };
const ask = (route, method = 'GET') => handleFanart(new Request(`https://api.chilpa.app/fanart/${route}`, { method }), env, route);

async function withReply(reply, run) {
  const before = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); if (reply instanceof Error) throw reply; return reply; };
  try { return [await run(), asked]; } finally { globalThis.fetch = before; }
}

test('only the backgrounds come back, the most liked first, from its own hosts over https', () => {
  assert.deepEqual(backgrounds({ name: 'x', artistbackground: [
    { id: '1', url: 'http://assets.fanart.tv/a.jpg', likes: '2' }, { id: '2', url: 'https://assets.fanart.tv/b.jpg', likes: '9' },
    { id: '3', url: 'https://fanart.tv.example/c.jpg', likes: '99' }, { id: '4' }, null] }),
  [{ id: '2', url: 'https://assets.fanart.tv/b.jpg', likes: 9 }, { id: '1', url: 'https://assets.fanart.tv/a.jpg', likes: 2 }]);
  for (const nothing of [null, {}, { artistbackground: 'x' }, []]) assert.deepEqual(backgrounds(nothing), []);
});

test('nothing but an artist id is asked for', async () => {
  for (const route of ['', 'music', 'music/latest', `movies/${ID}`, `music/${ID}/x`, `music/${ID.toUpperCase()}`, 'music/..%2Fmovies']) {
    const [reply, asked] = await withReply(new Response('{}'), () => ask(route));
    assert.equal(reply.status, 404, route);
    assert.equal(asked.length, 0);
  }
  assert.equal((await ask(`music/${ID}`, 'POST')).status, 405);
  assert.equal((await handleFanart(new Request('https://api.chilpa.app/'), {}, `music/${ID}`)).status, 503);
});

test('an unknown artist has none, and a refusal or a dead line never shows the key', async () => {
  const [none, asked] = await withReply(new Response('{}', { status: 404 }), () => ask(`music/${ID}`));
  assert.equal(none.status, 200);
  assert.deepEqual(await none.json(), { backgrounds: [] });
  assert.equal(new URL(asked[0]).pathname, `/v3.2/music/${ID}`);
  for (const bad of [new Response('project-key', { status: 401 }), new Error('https://x/?api_key=project-key'), new Response('not json')]) {
    const [reply] = await withReply(bad, () => ask(`music/${ID}`));
    assert.equal(reply.status, 502);
    assert.ok(!(await reply.text()).includes('project-key'));
  }
});
