const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  getClearWebsiteDataOptions,
  setFileDataClearingEnabled,
  shouldClearFileData,
  clearWebsiteData
} = require('../lib/browsing-data');

describe('website data clearing', () => {
  it('clears regular web data but preserves app-owned file data and omits downloads', () => {
    const regularSession = {};
    const options = getClearWebsiteDataOptions(regularSession);
    assert.equal(shouldClearFileData(regularSession), false);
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

  it('includes file:// only for an explicitly marked private session', async () => {
    const regularSession = { async clearData(options) { this.regularOptions = options; } };
    const privateSession = { async clearData(options) { this.privateOptions = options; } };
    assert.equal(setFileDataClearingEnabled(privateSession, true), true);
    assert.equal(shouldClearFileData(privateSession), true);
    assert.equal(shouldClearFileData(regularSession), false);

    await clearWebsiteData(privateSession);
    await clearWebsiteData(regularSession);
    assert.equal(Object.hasOwn(privateSession.privateOptions, 'excludeOrigins'), false);
    assert.deepEqual(regularSession.regularOptions.excludeOrigins, ['file://']);
    assert.equal(privateSession.privateOptions.dataTypes.includes('downloads'), false);
    assert.equal(regularSession.regularOptions.dataTypes.includes('downloads'), false);

    setFileDataClearingEnabled(privateSession, false);
    assert.deepEqual(getClearWebsiteDataOptions(privateSession).excludeOrigins, ['file://']);
    assert.equal(setFileDataClearingEnabled(null, true), false);
  });
});
