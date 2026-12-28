const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'neo-social.js'), 'utf8');

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

describe('NeoSocial moderation source contracts', () => {
  it('publishPost and publishReel submit pending content with an honest status message', () => {
    const post = section('async function publishPost()', 'async function publishReel()');
    const reel = section('async function publishReel()', 'async function renderProfile(');

    for (const body of [post, reel]) {
      assert.match(body, /moderationStatus:\s*"pending"/);
      assert.match(body, /submitted for moderation/);
    }
  });

  it('public feeds request and retain only approved documents', () => {
    assert.match(source, /approvedOnly = false/);
    assert.match(source, /if \(approvedOnly\) \{[\s\S]*?query = query\.where\([\s\S]*?"moderationStatus"[\s\S]*?"approved"/);
    assert.match(source, /getDocs\(NS\.posts, true\)\)\.filter\(post => post\.moderationStatus === "approved"\)/);
    assert.match(source, /getDocs\(NS\.reels, true\)\)\.filter\(reel => reel\.moderationStatus === "approved"\)/);
  });

  it('profile queries preserve author access and filter other viewers', () => {
    const body = section(
      'async function getUserPosts(',
      'function renderSearch('
    );

    assert.match(body, /canViewAllStatuses/);
    assert.match(body, /if \(!canViewAllStatuses\)/);
    assert.match(body, /query = query\.where\(/);
    assert.match(body, /post\.moderationStatus === "approved"/);
  });

  it('keeps admin reads unfiltered and bumps the browser script version', () => {
    const admin = section('async function renderAdmin(', 'function renderAdminUser(');
    assert.match(admin, /await getDocs\(\s*NS\.posts\s*\)/);
    assert.match(admin, /await getDocs\(NS\.reels\)/);
    assert.doesNotMatch(admin, /getDocs\(NS\.posts, true\)/);
    assert.doesNotMatch(admin, /getDocs\(NS\.reels, true\)/);

    const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.match(index, /<script src="neo-social\.js\?v=0\.1\.82-moderation"><\/script>/);
  });
});
