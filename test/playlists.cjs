const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.CHILPA_PROXY_TEST_BUILD;
assert.ok(build, 'test/unit.sh compiles the worker into a temporary folder');
const { routeOf } = require(path.join(build, 'playlists.js'));

const UUID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const tidal = (route, query = '') => routeOf('tidal', route, new URLSearchParams(query));

test('a playlist and its items keep their routes', () => {
  assert.equal(tidal(`playlist/${UUID}`).path, `/playlists/${UUID}`);
  assert.equal(tidal(`playlist/${UUID}/items`).path, `/playlists/${UUID}/relationships/items`);
  assert.equal(tidal('playlist/not-a-uuid'), null);
});

test('one track or one album is read by its numeric id', () => {
  assert.deepEqual(tidal('track/77646168'), { path: '/tracks/77646168', passed: ['countryCode', 'include', 'page[cursor]', 'locale'] });
  assert.equal(tidal('album/77646164').path, '/albums/77646164');
  assert.equal(tidal('track/abc'), null);
  assert.equal(tidal('track/1/credits'), null, 'nothing below a track');
  assert.equal(tidal('artist/1'), null, 'only tracks and albums');
});

test('a batch of tracks takes 1 to 20 numeric ids and passes them on', () => {
  const batch = tidal('tracks', `filter[id]=${Array.from({ length: 20 }, (_, i) => i + 1).join(',')}`);
  assert.equal(batch.path, '/tracks');
  assert.ok(batch.passed.includes('filter[id]'));
  assert.equal(tidal('tracks'), null, 'no ids');
  assert.equal(tidal('tracks', 'filter[id]='), null, 'an empty list');
  assert.equal(tidal('tracks', 'filter[id]=1,,2'), null, 'an empty id');
  assert.equal(tidal('tracks', 'filter[id]=1,x'), null, 'an id that is not a number');
  assert.equal(tidal('tracks', `filter[id]=${Array.from({ length: 21 }, (_, i) => i + 1).join(',')}`), null, 'more than one read');
});

test('the other provider only reads playlists', () => {
  assert.equal(routeOf('spotify', 'playlist/37i9dQZF1DXcBWIGoYBM5M/tracks', new URLSearchParams()).path, '/playlists/37i9dQZF1DXcBWIGoYBM5M/tracks');
  assert.equal(routeOf('spotify', 'track/1', new URLSearchParams()), null);
  assert.equal(routeOf('spotify', 'tracks', new URLSearchParams('filter[id]=1')), null);
});
