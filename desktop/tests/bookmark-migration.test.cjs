const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadBookmarkFunctions() {
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
  const start = renderer.indexOf('const pageBookmarksKey');
  const end = renderer.indexOf('function removePageBookmark');
  assert.ok(start >= 0 && end > start, 'bookmark migration block must exist');
  const values = new Map();
  const localStorage = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
  const context = vm.createContext({
    localStorage,
    URL,
    console,
    document: { getElementById() { return null; } }
  });
  const block = renderer.slice(start, end);
  vm.runInContext(block + '\nthis.bookmarkTestApi = { migrateBookmarkStores, rememberBookmarkDeletion, clearBookmarkDeletion, readBookmarkDeletions };', context);
  return { api: context.bookmarkTestApi, values };
}

describe('bookmark legacy-store migration', () => {
  it('does not reimport a deleted bookmark from legacy backups', () => {
    const { api, values } = loadBookmarkFunctions();
    const deleted = 'https://deleted.example/';
    const kept = 'https://kept.example/';
    const legacy = 'https://legacy.example/';
    values.set('neofind.pageBookmarks', '[]');
    values.set('neofind.importedBookmarks', JSON.stringify([
      { url: deleted, title: 'Deleted' },
      { url: kept, title: 'Kept' }
    ]));
    values.set('neofind.bookmarks', JSON.stringify([
      { url: deleted, title: 'Deleted duplicate' },
      { url: legacy, title: 'Legacy' }
    ]));
    const importedBackup = values.get('neofind.importedBookmarks');
    const oldBackup = values.get('neofind.bookmarks');

    api.rememberBookmarkDeletion(deleted);
    const first = api.migrateBookmarkStores();
    const second = api.migrateBookmarkStores();
    assert.deepEqual(Array.from(first, item => item.url), [kept, legacy]);
    assert.deepEqual(Array.from(second, item => item.url), [kept, legacy]);
    assert.equal(second.some(item => item.url === deleted), false);
    assert.equal(values.get('neofind.importedBookmarks'), importedBackup);
    assert.equal(values.get('neofind.bookmarks'), oldBackup);
    assert.ok(api.readBookmarkDeletions().includes(deleted));
  });

  it('lets an explicitly re-added bookmark replace its tombstone', () => {
    const { api, values } = loadBookmarkFunctions();
    const url = 'https://readded.example/';
    values.set('neofind.pageBookmarks', '[]');
    values.set('neofind.importedBookmarks', JSON.stringify([{ url, title: 'Old title' }]));
    values.set('neofind.bookmarks', '[]');
    api.rememberBookmarkDeletion(url);
    assert.equal(api.migrateBookmarkStores().length, 0);

    values.set('neofind.pageBookmarks', JSON.stringify([{ url, title: 'Re-added' }]));
    api.clearBookmarkDeletion(url);
    const migrated = api.migrateBookmarkStores();
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].title, 'Re-added');
    assert.equal(api.readBookmarkDeletions().includes(url), false);
  });
});
