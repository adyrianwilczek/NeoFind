const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} = require('@firebase/rules-unit-testing');
const firebase = require('firebase/compat/app').default;
require('firebase/compat/firestore');
require('firebase/compat/storage');

const PROJECT_ID = 'demo-neofind-tests';
const RULES_PATH = process.env.STORAGE_RULES_PATH
  ? path.resolve(process.env.STORAGE_RULES_PATH)
  : path.join(__dirname, '..', 'storage.rules');

let testEnv;

function auth(uid) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.test`,
    email_verified: true
  });
}

function put(context, filePath, options = {}) {
  const data = options.data || Buffer.from('test image');
  return context.storage().ref(filePath).put(data, {
    contentType: options.contentType || 'image/png'
  });
}

async function seedStorage(filePath, contentType = 'image/png') {
  await testEnv.withSecurityRulesDisabled(async context => {
    await context.storage().ref(filePath).put(Buffer.from('seeded private data'), {
      contentType
    });
  });
}

async function seedFirestore(callback) {
  await testEnv.withSecurityRulesDisabled(async context => {
    await callback(context.firestore());
  });
}

describe('NeoFind Storage rules', { concurrency: 1 }, () => {
  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8')
      },
      storage: { rules: fs.readFileSync(RULES_PATH, 'utf8') }
    });
  });

  after(async () => {
    if (testEnv) await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearStorage();
    await testEnv.clearFirestore();
  });

  it('denies avatar uploads but preserves public reads and owner deletes', async () => {
    const alice = auth('alice');
    const filePath = 'social/avatars/alice/avatar.png';
    await seedStorage(filePath);
    await assertFails(put(alice, filePath));
    await assertSucceeds(testEnv.unauthenticatedContext().storage().ref(filePath).getMetadata());
    await assertSucceeds(alice.storage().ref(filePath).delete());
  });

  it('rejects avatar uploads from globally or NeoSocial banned users', async () => {
    const globallyBanned = auth('globalbanned');
    const sociallyBanned = auth('socialbanned');
    await seedFirestore(async db => {
      await db.collection('bannedUsers').doc('globalbanned@example.test').set({
        reason: 'Storage test ban'
      });
      await db.collection('socialProfiles').doc('socialbanned').set({
        uid: 'socialbanned',
        banned: true
      });
    });

    await assertFails(put(globallyBanned, 'social/avatars/globalbanned/avatar.png'));
    await assertFails(put(sociallyBanned, 'social/avatars/socialbanned/avatar.png'));

    const control = auth('control');
    await assertFails(put(control, 'social/avatars/control/avatar.png'));
    const reissued = testEnv.authenticatedContext('control', {
      email: 'new-control@example.test',
      email_verified: true,
      identity_version: 2,
      identity_email: 'new-control@example.test'
    });
    await assertFails(put(reissued, 'social/avatars/control/avatar.png'));
  });

  it('rejects another user and anonymous writes or deletes', async () => {
    const alice = auth('alice');
    const bob = auth('bob');
    const filePath = 'social/avatars/alice/avatar.png';
    await seedStorage(filePath);

    await assertFails(put(bob, filePath));
    await assertFails(put(testEnv.unauthenticatedContext(), filePath));
    await assertFails(bob.storage().ref(filePath).delete());
    await assertFails(testEnv.unauthenticatedContext().storage().ref(filePath).delete());
    await assertFails(put(bob, 'social/avatars/bob/../../alice/avatar.png'));
  });

  it('rejects unsupported formats, empty files and files over 5 MB', async () => {
    const alice = auth('alice');
    await assertFails(put(alice, 'social/avatars/alice/avatar.gif', {
      contentType: 'image/gif'
    }));
    await assertFails(put(alice, 'social/avatars/alice/avatar.txt', {
      contentType: 'text/plain'
    }));
    await assertFails(put(alice, 'social/avatars/alice/empty.png', {
      data: Buffer.alloc(0)
    }));
    await assertFails(put(alice, 'social/avatars/alice/large.png', {
      data: Buffer.alloc(5 * 1024 * 1024 + 1)
    }));
  });

  it('allows public avatar gets without exposing directory listings', async () => {
    const alice = auth('alice');
    const bob = auth('bob');
    const anonymous = testEnv.unauthenticatedContext();
    const filePath = 'social/avatars/alice/avatar.png';
    await seedStorage(filePath);
    await assertSucceeds(anonymous.storage().ref(filePath).getMetadata());
    await assertFails(alice.storage().ref('social/avatars/alice').listAll());
    await assertFails(bob.storage().ref('social/avatars/alice').listAll());
    await assertFails(anonymous.storage().ref('social/avatars/alice').listAll());
  });

  it('keeps default deny for paths outside the avatar shape', async () => {
    const alice = auth('alice');
    await assertFails(put(alice, 'social/avatars/alice/nested/avatar.png'));
    await assertFails(put(alice, 'social/other/alice/avatar.png'));
  });

  it('denies legacy chat media reads, writes, listings and deletes while disabled', async () => {
    const imagePath = 'chat-images/alice@example.test__bob@example.test/alice/private.png';
    const voicePath = 'voiceMessages/alice@example.test__bob@example.test/alice/private.webm';
    await seedStorage(imagePath);
    await seedStorage(voicePath, 'audio/webm');
    const alice = auth('alice');
    const bob = auth('bob');
    const anonymous = testEnv.unauthenticatedContext();

    await assertFails(alice.storage().ref(imagePath).getMetadata());
    await assertFails(bob.storage().ref(imagePath).getMetadata());
    await assertFails(anonymous.storage().ref(imagePath).getMetadata());
    await assertFails(put(alice, imagePath));
    await assertFails(put(alice, voicePath, { contentType: 'audio/webm' }));
    await assertFails(alice.storage().ref('chat-images').listAll());
    await assertFails(alice.storage().ref(voicePath).listAll());
    await assertFails(alice.storage().ref(imagePath).delete());
    await assertFails(alice.storage().ref(voicePath).delete());
  });

  it('denies reel upload and playback while reel moderation is disabled', async () => {
    const filePath = 'social/reels/alice/private.mp4';
    await seedStorage(filePath, 'video/mp4');
    const alice = auth('alice');
    const anonymous = testEnv.unauthenticatedContext();

    await assertFails(put(alice, filePath, { contentType: 'video/mp4' }));
    await assertFails(alice.storage().ref(filePath).getMetadata());
    await assertFails(anonymous.storage().ref(filePath).getMetadata());
    await assertFails(alice.storage().ref(filePath).delete());
  });
});
