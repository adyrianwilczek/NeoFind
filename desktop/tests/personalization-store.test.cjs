const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PersonalizationStore } = require('../lib/personalization-store');

const temporaryDirectories = [];
function temporaryFile() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neofind-preferences-test-'));
  temporaryDirectories.push(directory);
  return path.join(directory, 'personalization.json');
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('personalization store', () => {
  it('fails safe before legacy privacy migration and exposes per-field migration flags', () => {
    const store = new PersonalizationStore(temporaryFile());
    const state = store.getState();
    assert.equal(state.searchProvider, 'google');
    assert.equal(state.newTabBackground, 'classic');
    assert.equal(state.historySavingDisabled, true);
    assert.equal(state.language, 'en');
    assert.equal(state.migrateLanguage, true);
    assert.equal(state.migrateSearchProvider, true);
    assert.equal(state.migrateNewTabBackground, true);
    assert.equal(state.migrateHistorySavingDisabled, true);
  });

  it('persists valid fields independently and reloads them in a new instance', () => {
    const file = temporaryFile();
    const store = new PersonalizationStore(file);
    store.update({ searchProvider: 'duckduckgo' });
    assert.equal(store.getState().migrateSearchProvider, false);
    assert.equal(store.getState().migrateNewTabBackground, true);

    store.update({ newTabBackground: 'mountains', historySavingDisabled: false });
    const reloaded = new PersonalizationStore(file).getState();
    assert.equal(reloaded.searchProvider, 'duckduckgo');
    assert.equal(reloaded.newTabBackground, 'mountains');
    assert.equal(reloaded.historySavingDisabled, false);
    assert.equal(reloaded.migrateHistorySavingDisabled, false);
  });

  it('rejects unknown fields and invalid values without corrupting the file', () => {
    const file = temporaryFile();
    const store = new PersonalizationStore(file);
    assert.throws(() => store.update({ searchProvider: 'ulululu' }), /searchProvider/);
    assert.throws(() => store.update({ newTabBackground: '../../secret' }), /newTabBackground/);
    assert.throws(() => store.update({ historySavingDisabled: 'yes' }), /historySavingDisabled/);
    assert.throws(() => store.update({ cookies: true }), /Unsupported/);
    assert.equal(fs.existsSync(file), false);
  });

  it('migrates only missing fields and never overwrites a newer choice', () => {
    const file = temporaryFile();
    const store = new PersonalizationStore(file);
    store.update({ searchProvider: 'bing', language: 'pl' });
    const state = store.migrate({
      searchProvider: 'google',
      newTabBackground: 'sunset',
      historySavingDisabled: false,
      language: 'fr'
    });
    assert.equal(state.searchProvider, 'bing');
    assert.equal(state.language, 'pl');
    assert.equal(state.newTabBackground, 'sunset');
    assert.equal(state.historySavingDisabled, false);
    assert.equal(state.migrateSearchProvider, false);
    assert.equal(state.migrateNewTabBackground, false);
    assert.equal(state.migrateHistorySavingDisabled, false);
    assert.equal(state.migrateLanguage, false);
  });

  it('preserves unknown version-1 fields and refuses to downgrade a newer schema', () => {
    const file = temporaryFile();
    fs.writeFileSync(file, JSON.stringify({ version: 1, searchProvider: 'bing', futureSetting: { enabled: true } }));
    const store = new PersonalizationStore(file);
    store.update({ newTabBackground: 'sky' });
    const versionOne = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(versionOne.futureSetting, { enabled: true });
    assert.equal(versionOne.searchProvider, 'bing');
    assert.equal(versionOne.newTabBackground, 'sky');
    assert.equal(versionOne.version, 1);

    const newerDocument = { version: 2, searchProvider: 'duckduckgo', futureSetting: 'keep' };
    fs.writeFileSync(file, JSON.stringify(newerDocument));
    const newer = new PersonalizationStore(file);
    assert.equal(newer.getState().searchProvider, 'duckduckgo');
    assert.throws(() => newer.update({ searchProvider: 'google' }), /read-only/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), newerDocument);
  });
});
