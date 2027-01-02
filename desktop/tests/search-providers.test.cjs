const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  SEARCH_PROVIDERS,
  getSearchProviderCatalog,
  normalizeSearchProvider,
  buildSearchUrl
} = require('../lib/search-providers');

describe('search provider catalog', () => {
  it('contains only real, explicit HTTPS providers and no fake ulululu provider', () => {
    assert.deepEqual(SEARCH_PROVIDERS.map(provider => provider.id), [
      'google', 'neofind', 'bing', 'duckduckgo', 'wikipedia'
    ]);
    assert.equal(SEARCH_PROVIDERS.some(provider => provider.id === 'ulululu'), false);
    for (const provider of SEARCH_PROVIDERS) {
      assert.match(provider.searchUrl, /^https:\/\//);
      assert.match(provider.logoUrl, /^logos\//);
    }
  });

  it('normalizes unknown providers to Google and returns serializable catalog entries', () => {
    assert.equal(normalizeSearchProvider('duckduckgo'), 'duckduckgo');
    assert.equal(normalizeSearchProvider('ulululu'), 'google');
    assert.equal(normalizeSearchProvider(''), 'google');
    const catalog = getSearchProviderCatalog();
    assert.equal(catalog.length, SEARCH_PROVIDERS.length);
    assert.equal(Object.hasOwn(catalog[0], 'searchUrl'), false);
    assert.doesNotThrow(() => JSON.stringify(catalog));
  });

  it('builds encoded search URLs and rejects empty queries', () => {
    assert.equal(
      buildSearchUrl('duckduckgo', 'NeoFind & privacy'),
      'https://duckduckgo.com/?q=NeoFind%20%26%20privacy'
    );
    assert.equal(
      buildSearchUrl('neofind', 'test'),
      'https://neofind.pl/app/?q=test'
    );
    assert.equal(buildSearchUrl('unknown', 'test'), 'https://www.google.com/search?q=test');
    assert.equal(buildSearchUrl('google', '   '), '');
  });

  it('builds category URLs for the selected provider and declares unsupported categories', () => {
    assert.equal(
      buildSearchUrl('google', 'cats', 'images'),
      'https://www.google.com/search?q=cats&tbm=isch'
    );
    assert.equal(
      buildSearchUrl('bing', 'cats', 'videos'),
      'https://www.bing.com/videos/search?q=cats'
    );
    assert.equal(
      buildSearchUrl('duckduckgo', 'cats', 'news'),
      'https://duckduckgo.com/?q=cats&iar=news&ia=news'
    );
    assert.equal(
      buildSearchUrl('neofind', 'cats', 'images'),
      'https://neofind.pl/app/?q=cats'
    );
    const catalog = getSearchProviderCatalog();
    assert.deepEqual(catalog.find(provider => provider.id === 'google').categories, ['web', 'images', 'news', 'videos']);
    assert.deepEqual(catalog.find(provider => provider.id === 'wikipedia').categories, ['web']);
  });
});

describe('recommendation domain matchers', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
  const arrayMatch = renderer.match(/const neoRecommendationSites=(\[[\s\S]*?\n\]);/);
  assert.ok(arrayMatch, 'recommendation matcher array must be present');
  const sites = vm.runInNewContext('(' + arrayMatch[1] + ')');

  for (const [category, domain] of [
    ['Online shopping', 'allegro.pl'],
    ['Music', 'spotify.com'],
    ['Movies', 'netflix.com']
  ]) {
    it('matches ' + domain + ' directly, through www and through a subdomain', () => {
      const site = sites.find(entry => entry.category.en === category);
      assert.ok(site, category + ' recommendation must exist');
      for (const host of [domain, 'www.' + domain, 'shop.' + domain]) {
        assert.equal(site.match(host), true, host);
      }
      assert.equal(site.match('not-' + domain), false);
    });
  }

  it('normalizes a leading www before matching recommendation hosts', () => {
    const start = renderer.indexOf('function normalizeNeoRecommendationHost');
    const end = renderer.indexOf('function renderNeoRecommendation', start);
    assert.ok(start >= 0 && end > start, 'recommendation host normalizer must exist');
    const normalize = vm.runInNewContext('(' + renderer.slice(start, end) + ')', { URL });
    assert.equal(normalize('https://www.allegro.pl/oferta'), 'allegro.pl');
    assert.equal(normalize('https://www.shop.spotify.com/play'), 'shop.spotify.com');
    assert.equal(normalize('not a URL'), '');
  });
});
