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
  it('publishes posts for moderation while reel publishing is honestly disabled', () => {
    const post = section('async function publishPost()', 'async function publishReel()');
    const reel = section('async function publishReel()', 'async function renderProfile(');
    const create = section('async function renderCreate(', 'async function publishPost()');

    assert.match(post, /moderationStatus:\s*"pending"/);
    assert.match(post, /submitted for moderation/);
    assert.match(reel, /if \(reelsPublishingUnavailable\(\)\)/);
    assert.match(reel, /toast\(reelsUnavailableMessage\(\)\)/);
    assert.match(create, /reelsDisabled \? "disabled" : ""/);
    assert.match(create, /reelsUnavailableMessage/);
  });

  it('keeps demo seeds and moderation writes compatible with current rules', () => {
    const seed = section('async function seedNeoSocialDemoData()', 'async function moderateDemoItem(');
    const ban = section('async function toggleBan(', '/* =========================================================\n       DELETE POST');

    assert.doesNotMatch(seed, /batch\.set\(db\.collection\(NS\.reels\)/);
    assert.match(seed, /posts: 150, reels: 0, pendingPosts: 15, pendingReels: 0/);
    assert.match(seed, /Created 150 demo posts/);
    assert.match(ban, /const batch = db\.batch\(\)/);
    assert.match(ban, /batch\.set\(db\.collection\(NS\.moderation\)\.doc\(\)/);
    assert.match(ban, /await batch\.commit\(\)/);
  });

  it('omits handle writes while unique reservation is disabled', () => {
    const ensure = section('async function ensureProfile(', '/* =========================================================\n       FOLLOW SYSTEM');
    const save = section('async function saveProfile()', 'async function renderUserProfile(');
    const form = section('async function renderProfile(', 'async function saveProfile()');

    assert.match(ensure, /socialHandleChangesUnavailable\(\) \? \{\} : \{ handle: baseHandle \}/);
    assert.match(save, /handleChanged && socialHandleChangesUnavailable\(\)/);
    assert.match(save, /\.\.\.\(socialHandleChangesUnavailable\(\) \? \{\} : \{ handle \}\)/);
    assert.doesNotMatch(save, /handle:\s*handle,/);
    assert.match(form, /id="ns-edit-handle"[\s\S]*socialHandleChangesUnavailable\(\) \? "disabled" : ""/);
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
    assert.match(index, /<script src="neo-social\.js\?v=0\.1\.85-fail-closed"><\/script>/);
  });
});
