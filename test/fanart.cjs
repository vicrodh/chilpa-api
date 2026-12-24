const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pictures, handleFanart } = require(path.join(process.env.CHILPA_PROXY_TEST_BUILD, 'fanart.js'));

const ID = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';
const env = { FANARTTV_PROJECT_API_KEY: 'project-key' };
const ask = (route, method = 'GET') => handleFanart(new Request(`https://api.chilpa.app/fanart/${route}`, { method }), env, route);

async function withReply(reply, run) {
  const before = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); if (reply instanceof Error) throw reply; return reply; };
  try { return [await run(), asked]; } finally { globalThis.fetch = before; }
}

test('only the pictures of the kind asked for come back, the most liked first, from its own hosts over https', () => {
  assert.deepEqual(pictures({ name: 'x', artistthumb: [{ id: '7', url: 'https://assets.fanart.tv/t.jpg' }], artistbackground: [
    { id: '1', url: 'http://assets.fanart.tv/a.jpg', likes: '2' }, { id: '2', url: 'https://assets.fanart.tv/b.jpg', likes: '9' },
    { id: '3', url: 'https://fanart.tv.example/c.jpg', likes: '99' }, { id: '4' }, null] }, 'artistbackground'),
  [{ id: '2', url: 'https://assets.fanart.tv/b.jpg', likes: 9 }, { id: '1', url: 'https://assets.fanart.tv/a.jpg', likes: 2 }]);
  for (const nothing of [null, {}, { artistbackground: 'x' }, []]) assert.deepEqual(pictures(nothing, 'artistthumb'), []);
});

test('nothing but an artist id is asked for', async () => {
  for (const route of ['', 'music', 'music/latest', `movies/${ID}`, `music/${ID}/x`, `music/${ID.toUpperCase()}`, 'label', `label/${ID}/x`, `labels/${ID}`, 'music/..%2Fmovies']) {
    const [reply, asked] = await withReply(new Response('{}'), () => ask(route));
    assert.equal(reply.status, 404, route);
    assert.equal(asked.length, 0);
  }
  assert.equal((await ask(`music/${ID}`, 'POST')).status, 405);
  assert.equal((await handleFanart(new Request('https://api.chilpa.app/'), {}, `music/${ID}`)).status, 503);
});

test('backgrounds and portraits come in lists of their own', async () => {
  const sent = { artistbackground: [{ id: '1', url: 'https://assets.fanart.tv/wide.jpg', likes: '1' }], artistthumb: [{ id: '2', url: 'https://assets.fanart.tv/face.jpg', likes: '3' }], hdmusiclogo: [{ id: '3', url: 'https://assets.fanart.tv/logo.png' }] };
  const [reply] = await withReply(new Response(JSON.stringify(sent)), () => ask(`music/${ID}`));
  assert.deepEqual(await reply.json(), { backgrounds: [{ id: '1', url: 'https://assets.fanart.tv/wide.jpg', likes: 1 }], portraits: [{ id: '2', url: 'https://assets.fanart.tv/face.jpg', likes: 3 }] });
});

test('an unknown artist has none, and a refusal or a dead line never shows the key', async () => {
  const [none, asked] = await withReply(new Response('{}', { status: 404 }), () => ask(`music/${ID}`));
  assert.equal(none.status, 200);
  assert.deepEqual(await none.json(), { backgrounds: [], portraits: [] });
  assert.equal(new URL(asked[0]).pathname, `/v3.2/music/${ID}`);
  for (const bad of [new Response('project-key', { status: 401 }), new Error('https://x/?api_key=project-key'), new Response('not json')]) {
    const [reply] = await withReply(bad, () => ask(`music/${ID}`));
    assert.equal(reply.status, 502);
    assert.ok(!(await reply.text()).includes('project-key'));
  }
});

test('the logos of a label come from its own list, each with its colour', async () => {
  const sent = { name: 'Label', musiclabel: [{ id: '1', url: 'https://assets.fanart.tv/white.png', colour: 'white', likes: '1' }, { id: '2', url: 'http://assets.fanart.tv/ink.png', colour: 'colour', likes: '4' }, { id: '3', url: 'https://evil.example/x.png' }] };
  const [reply, asked] = await withReply(new Response(JSON.stringify(sent)), () => ask(`label/${ID}`));
  assert.equal(new URL(asked[0]).pathname, `/v3.2/music/labels/${ID}`);
  assert.deepEqual(await reply.json(), { logos: [{ id: '2', url: 'https://assets.fanart.tv/ink.png', likes: 4, colour: 'colour' }, { id: '1', url: 'https://assets.fanart.tv/white.png', likes: 1, colour: 'white' }] });
  const [none] = await withReply(new Response('{}', { status: 404 }), () => ask(`label/${ID}`));
  assert.deepEqual(await none.json(), { logos: [] });
});
