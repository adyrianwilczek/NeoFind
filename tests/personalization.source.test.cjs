const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const index = read('index.html');
const social = read('neo-social.js');
const holiday = read('holiday.js');
const firestore = read('firestore.rules');
const storage = read('storage.rules');

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

describe('personalization regression contracts', () => {
  it('applies result density classes to the same element targeted by CSS', () => {
    assert.match(index, /#results\.nf-result-density-compact\s*>\s*\.result/);
    assert.match(index, /#results\.nf-result-density-comfortable\s*>\s*\.result/);
    assert.match(index, /#results\.nf-result-density-spacious\s*>\s*\.result/);
    assert.doesNotMatch(index, /body\.nf-custom-layout\.nf-result-density-/);
  });

  it('honors manual and system reduced-motion settings and cleans up JS effects', () => {
    assert.match(index, /function neoFindReducedMotion\s*\(/);
    assert.match(index, /function syncNeoFindThemeEffects\s*\(/);
    assert.match(index, /prefers-reduced-motion:\s*reduce/);
    assert.match(index, /neoFindPersonalization/);
    assert.match(index, /neo-space-star/);
    const applyTheme = section(index, 'function applyTheme(theme){', '// Restore the user');
    assert.match(applyTheme, /syncNeoFindThemeEffects\s*\(\s*\)/);
    const effects = section(index, 'function syncNeoFindThemeEffects(){', 'window.neoFindReducedMotion =');
    assert.match(effects, /neoFindReducedMotion\s*\(\s*\)/);
  });

  it('connects holiday decorations to the personalization motion setting', () => {
    assert.match(holiday, /neoFindPersonalization/);
    assert.match(holiday, /syncNeoHolidayMotion/);
    assert.match(holiday, /reduced-motion/);
    assert.match(holiday, /addEventListener\(["']storage["']/);
  });

  it('uses one profile editor and reports Auth synchronization failures honestly', () => {
    const changeName = section(index, 'async function changeDisplayName(){', 'async function sendChatMessage()');
    assert.match(changeName, /openNeoSocialProfile/);
    assert.doesNotMatch(changeName, /prompt\s*\(/);
    assert.match(social, /window\.openNeoSocialProfile\s*=/);
    assert.match(social, /Auth synchronization failed/);
  });

  it('restricts avatar uploads to validated owner-owned image files', () => {
    assert.match(social, /ALLOWED_AVATAR_TYPES/);
    assert.match(social, /image\/jpeg/);
    assert.match(social, /image\/png/);
    assert.match(social, /image\/webp/);
    assert.match(storage, /match \/social\/avatars\/\{userId\}\/\{fileName\}/);
    assert.match(storage, /request\.auth\.uid == userId/);
    assert.match(storage, /request\.resource\.contentType/);
    assert.match(storage, /allow get: if true/);
  });

  it('keeps social profile writes closed during UID migration', () => {
    const socialRules = section(firestore, 'NEO SOCIAL: TEMPORARY FAIL-CLOSED CONTRACT', 'GLOBAL UPDATE ANNOUNCEMENT');
    assert.match(socialRules, /match \/socialProfiles\/\{userId\}/);
    assert.match(socialRules, /allow get: if isOwner\(userId\)/);
    assert.match(socialRules, /allow list, create, update, delete: if false/);
    assert.doesNotMatch(socialRules, /allow read: if true/);
  });

  it('protects NeoAI memory, chats and messages by owner', () => {
    assert.match(firestore, /match \/neoAiMemory\/\{userId\}/);
    assert.match(firestore, /match \/neoAiChats\/\{chatId\}/);
    assert.match(firestore, /match \/messages\/\{messageId\}/);
    assert.match(firestore, /summary\.size\(\) <= 10000/);
    assert.match(firestore, /role in \['user', 'assistant'\]/);
  });

  it('handles profile-open failures and rejects blank NeoAI chat titles', () => {
    const openProfile = section(social, 'window.openNeoSocialProfile =', 'window.openNeoSocial =');
    assert.match(openProfile, /catch \(error\)/);
    assert.match(openProfile, /toast\(/);
    assert.match(openProfile, /ok: false/);
    assert.match(index, /function neoAiNormalizedChatTitle\s*\(/);
    const rename = section(index, 'async function renameNeoAiChat', 'async function toggleNeoAiChatPin');
    assert.match(rename, /if\(!title\)/);
    assert.match(rename, /title,updatedAt/);
  });

  it('traps keyboard focus inside the two personalization studios', () => {
    assert.match(index, /function trapNeoStudioFocus\s*\(/);
    assert.match(index, /event\.key === ["']Tab["']/);
  });
});
