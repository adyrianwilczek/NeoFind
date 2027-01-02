const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  readRecentSites,
  recordRecentSite,
  clearRecentSites
} = require('../lib/recent-sites');

const temporaryDirectories = [];
function temporaryFile() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neofind-recent-test-'));
  temporaryDirectories.push(directory);
  return path.join(directory, 'recent-sites.json');
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('recent-site privacy store', () => {
  it('does not write anything while history saving is disabled', () => {
    const file = temporaryFile();
    assert.equal(recordRecentSite(file, { url: 'https://example.test/private', title: 'Private' }, true), false);
    assert.equal(recordRecentSite(file, { url: 'https://example.test/default-off', title: 'Default off' }), false);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(readRecentSites(file), []);
  });

  it('deduplicates URLs, limits titles and rejects non-web URLs', () => {
    const file = temporaryFile();
    assert.equal(recordRecentSite(file, { url: 'https://example.test/a', title: 'A' }, false), true);
    assert.equal(recordRecentSite(file, { url: 'https://example.test/b', title: 'B'.repeat(400) }, false), true);
    assert.equal(recordRecentSite(file, { url: 'https://example.test/a', title: 'A2' }, false), true);
    assert.equal(recordRecentSite(file, { url: 'javascript:alert(1)', title: 'Bad' }, false), false);
    const rows = readRecentSites(file);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].url, 'https://example.test/a');
    assert.equal(rows[0].title, 'A2');
    assert.equal(rows[1].title.length, 250);
  });

  it('clears the on-disk recent-site data', () => {
    const file = temporaryFile();
    recordRecentSite(file, { url: 'https://example.test/', title: 'Example' }, false);
    assert.equal(fs.existsSync(file), true);
    assert.equal(clearRecentSites(file), true);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(readRecentSites(file), []);
  });
});
