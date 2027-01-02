const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  getClearWebsiteDataOptions,
  clearWebsiteData
} = require('../lib/browsing-data');

describe('website data clearing', () => {
  it('clears web data but excludes the file origin used by app preferences and omits downloads', () => {
    const options = getClearWebsiteDataOptions();
    assert.deepEqual(options.excludeOrigins, ['file://']);
    assert.ok(options.dataTypes.includes('cookies'));
    assert.ok(options.dataTypes.includes('localStorage'));
    assert.ok(options.dataTypes.includes('cache'));
    assert.equal(options.dataTypes.includes('downloads'), false);
  });

  it('uses the scoped Electron 38 API and never falls back to unscoped clearing', async () => {
    let received;
    const session = {
      async clearData(options) { received = options; },
      async clearStorageData() { throw new Error('unscoped fallback must not be called'); },
      async clearCache() { throw new Error('separate unscoped cache clearing must not be called'); }
    };
    await clearWebsiteData(session);
    assert.deepEqual(received, getClearWebsiteDataOptions());
    await assert.rejects(() => clearWebsiteData({}), /clearData/);
  });
});
