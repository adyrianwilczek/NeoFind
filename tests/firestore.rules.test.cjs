const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} = require('@firebase/rules-unit-testing');
const firebase = require('firebase/compat/app').default;
require('firebase/compat/firestore');

const PROJECT_ID = 'demo-neofind-tests';
const RULES_PATH = process.env.FIRESTORE_RULES_PATH
  ? path.resolve(process.env.FIRESTORE_RULES_PATH)
  : path.join(__dirname, '..', 'firestore.rules');

let testEnv;

function auth(uid, email = `${uid}@example.test`, verified = true) {
  return testEnv.authenticatedContext(uid, {
    email,
    email_verified: verified
  });
}

// Claims are deliberately explicit in attack regressions. Current rules must
// deny legacy records even when a matching claim is present.
function authWithLegacyClaim(uid, email, identityEmail = email) {
  return testEnv.authenticatedContext(uid, {
    email,
    email_verified: true,
    identity_version: 2,
    identity_email: identityEmail
  });
}

function firstAdminEmail() {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  const block = rules.match(/function hasAdminEmail\(\) \{([\s\S]*?)\n    \}/);
  assert.ok(block, 'hasAdminEmail block must exist');
  const email = block[1].match(/"([^"]+@[^"]+)"/);
  assert.ok(email, 'hasAdminEmail must have a control administrator');
  return email[1];
}

function timestamp() {
  return firebase.firestore.FieldValue.serverTimestamp();
}

function increment(value) {
  return firebase.firestore.FieldValue.increment(value);
}

async function seed(callback) {
  await testEnv.withSecurityRulesDisabled(async context => {
    await callback(context.firestore());
  });
}

async function seedRedeem() {
  await seed(async db => {
    await db.collection('redeemCodes').doc('globalcode').set({
      scope: 'global',
      active: true,
      orbs: 10,
      premiumDays: 0
    });
    await db.collection('users').doc('alice').set({
      email: 'alice@example.test',
      orbs: 0,
      premiumUntil: 0
    });
  });
}

async function seedSocialProfile(db, uid) {
  await db.collection('socialProfiles').doc(uid).set({
    uid,
    username: uid,
    handle: uid,
    avatar: '',
    bio: '',
    followers: 0,
    following: 0,
    verified: false,
    warnings: 0,
    banned: false,
    createdAt: timestamp()
  });
}

function socialPostData(uid, moderationStatus) {
  const data = {
    uid,
    username: uid,
    handle: uid,
    avatar: '',
    verified: false,
    text: 'Hello',
    imageUrl: '',
    likes: 0,
    comments: 0,
    createdAt: timestamp()
  };
  if (moderationStatus !== undefined) data.moderationStatus = moderationStatus;
  return data;
}

function socialReelData(uid, moderationStatus) {
  const data = {
    uid,
    username: uid,
    handle: uid,
    avatar: '',
    verified: false,
    videoUrl: 'https://example.test/reel.mp4',
    caption: 'Hello',
    publicId: 'NF-R-TEST',
    likes: 0,
    comments: 0,
    createdAt: timestamp()
  };
  if (moderationStatus !== undefined) data.moderationStatus = moderationStatus;
  return data;
}

describe('NeoFind Firestore rules — stage A smoke tests', { concurrency: 1 }, () => {
  before(async () => {
    const rules = fs.readFileSync(RULES_PATH, 'utf8');
    const hash = crypto.createHash('sha256').update(rules).digest('hex');
    console.log(`Rules under test: ${RULES_PATH}`);
    console.log(`Rules SHA-256: ${hash}`);

    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules }
    });
  });

  after(async () => {
    if (testEnv) await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('owner can create, read and update a profile; another user cannot read it', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const profile = alice.collection('users').doc('alice');

    await assertSucceeds(profile.set({
      email: 'alice@example.test',
      orbs: 0,
      bio: ''
    }));
    await assertSucceeds(profile.get());
    await assertSucceeds(profile.update({ bio: 'Hello' }));
    await assertFails(bob.collection('users').doc('alice').get());
  });

  it('denies legacy ratings for users and administrators during migration', async () => {
    await seed(async db => { await db.collection('ratings').doc('rating1').set({ user: 'alice@example.test' }); });
    const alice = auth('alice', 'alice@example.test').firestore();
    const admin = auth('admin', firstAdminEmail()).firestore();
    const data = { stars: 5, text: 'Valid', user: 'alice@example.test', date: timestamp() };
    await assertFails(alice.collection('ratings').doc('rating2').set(data));
    await assertFails(alice.collection('ratings').doc('rating1').get());
    await assertFails(alice.collection('ratings').get());
    await assertFails(admin.collection('ratings').doc('rating1').get());
    await assertFails(admin.collection('ratings').doc('rating1').delete());
  });

  it('denies legacy friend requests for every UID and claim', async () => {
    await seed(async db => { await db.collection('friendRequests').doc('relation').set({ from: 'alice@example.test', to: 'bob@example.test', status: 'accepted', date: timestamp() }); });
    const contexts = [auth('alice', 'alice@example.test').firestore(), auth('bob', 'bob@example.test').firestore(), auth('admin', firstAdminEmail()).firestore(), authWithLegacyClaim('new', 'alice@example.test').firestore()];
    for (const db of contexts) {
      await assertFails(db.collection('friendRequests').doc('relation').get());
      await assertFails(db.collection('friendRequests').get());
      await assertFails(db.collection('friendRequests').doc('new').set({ from: 'alice@example.test', to: 'bob@example.test', status: 'pending', date: timestamp() }));
      await assertFails(db.collection('friendRequests').doc('relation').update({ status: 'pending' }));
      await assertFails(db.collection('friendRequests').doc('relation').delete());
    }
  });

  it('denies social like writes and public reads but preserves owner direct get', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('post1').set({ uid: 'author' });
      await db.collection('socialLikes').doc('like1').set({ uid: 'alice', postId: 'post1', type: 'post' });
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const admin = auth('admin', firstAdminEmail()).firestore();
    await assertSucceeds(alice.collection('socialLikes').doc('like1').get());
    await assertFails(bob.collection('socialLikes').doc('like1').get());
    await assertFails(admin.collection('socialLikes').doc('like1').get());
    await assertFails(alice.collection('socialLikes').get());
    await assertFails(alice.collection('socialLikes').doc('like2').set({ uid: 'alice', postId: 'post1', type: 'post' }));
    await assertFails(alice.collection('socialLikes').doc('like1').update({ type: 'reel' }));
    await assertFails(alice.collection('socialLikes').doc('like1').delete());
    await assertFails(alice.collection('socialPosts').doc('post1').update({ likes: 1 }));
  });

  it('denies likes and public content from banned authors even with a claim', async () => {
    await seed(async db => {
      await db.collection('socialProfiles').doc('author').set({ uid: 'author', banned: true });
      await db.collection('socialPosts').doc('approved').set({ uid: 'author', moderationStatus: 'approved' });
    });
    const alice = authWithLegacyClaim('alice', 'alice@example.test').firestore();
    const author = auth('author', 'author@example.test').firestore();
    const admin = auth('admin', firstAdminEmail()).firestore();
    await assertFails(alice.collection('socialLikes').doc('like1').set({ uid: 'alice', postId: 'approved', type: 'post' }));
    await assertFails(alice.collection('socialPosts').doc('approved').get());
    await assertFails(admin.collection('socialPosts').doc('approved').get());
    await assertSucceeds(author.collection('socialPosts').doc('approved').get());
  });

  it('does not let a user change moderation or verification fields', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('post1').set({
        uid: 'alice',
        likes: 0,
        comments: 0,
        moderationStatus: 'approved'
      });
      await db.collection('socialProfiles').doc('alice').set({
        uid: 'alice',
        verified: false,
        banned: false,
        warnings: 0,
        followers: 0,
        following: 0
      });
    });

    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('socialPosts').doc('post1').update({
      moderationStatus: 'removed'
    }));
    await assertFails(db.collection('socialProfiles').doc('alice').update({
      verified: true
    }));
  });

  it('denies social follows and profile counter writes for legacy and admin clients', async () => {
    await seed(async db => {
      await seedSocialProfile(db, 'alice'); await seedSocialProfile(db, 'bob');
      await db.collection('socialFollows').doc('alice_bob').set({ uid: 'alice', followerUid: 'alice', followingUid: 'bob' });
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const admin = auth('admin', firstAdminEmail()).firestore();
    const claimed = authWithLegacyClaim('alice', 'alice@example.test').firestore();
    await assertSucceeds(alice.collection('socialProfiles').doc('alice').get());
    await assertSucceeds(alice.collection('socialFollows').doc('alice_bob').get());
    for (const db of [alice, admin, claimed]) {
      await assertFails(db.collection('socialProfiles').doc('bob').get());
      await assertFails(db.collection('socialFollows').doc('alice_bob').delete());
      await assertFails(db.collection('socialFollows').doc('alice_bob2').set({ uid: 'alice', followerUid: 'alice', followingUid: 'bob' }));
      await assertFails(db.collection('socialProfiles').doc('alice').update({ following: 2 }));
      await assertFails(db.collection('socialFollows').get());
    }
  });

  it('denies social comment writes and preserves only owner direct reads', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('post1').set({ uid: 'author' });
      await db.collection('socialComments').doc('comment1').set({ uid: 'alice', targetId: 'post1', type: 'post', text: 'Old' });
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(alice.collection('socialComments').doc('comment1').get());
    await assertFails(bob.collection('socialComments').doc('comment1').get());
    await assertFails(alice.collection('socialComments').get());
    await assertFails(alice.collection('socialComments').doc('comment2').set({ uid: 'alice', targetId: 'post1', type: 'post', text: 'New' }));
    await assertFails(alice.collection('socialComments').doc('comment1').update({ text: 'Edited' }));
    await assertFails(alice.collection('socialComments').doc('comment1').delete());
    await assertFails(alice.collection('socialPosts').doc('post1').update({ comments: 1 }));
  });

  it('denies new social posts for users, administrators and matching claims', async () => {
    await seed(async db => { await seedSocialProfile(db, 'alice'); await db.collection('socialPosts').doc('own').set(socialPostData('alice', 'pending')); });
    const contexts = [auth('alice', 'alice@example.test').firestore(), auth('admin', firstAdminEmail()).firestore(), authWithLegacyClaim('alice', 'alice@example.test').firestore()];
    for (const db of contexts) {
      await assertFails(db.collection('socialPosts').doc('new').set(socialPostData('alice', 'pending')));
      await assertFails(db.collection('socialPosts').doc('new').set(socialPostData('alice', 'approved')));
    }
    await assertSucceeds(contexts[0].collection('socialPosts').doc('own').get());
  });

  it('rejects a new post without moderation status', async () => {
    await seed(async db => seedSocialProfile(db, 'alice'));
    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('socialPosts').doc('public1').set(
      socialPostData('alice')
    ));
  });

  it('rejects new reels while upload and moderation are disabled', async () => {
    await seed(async db => seedSocialProfile(db, 'alice'));
    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('socialReels').doc('pending1').set(
      socialReelData('alice', 'pending')
    ));
  });

  it('rejects a new reel without moderation status', async () => {
    await seed(async db => seedSocialProfile(db, 'alice'));
    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('socialReels').doc('public1').set(
      socialReelData('alice')
    ));
  });

  it('limits post direct reads to the UID owner and denies public reads', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('pending').set(socialPostData('alice', 'pending'));
      await db.collection('socialPosts').doc('approved').set(socialPostData('author', 'approved'));
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const anonymous = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(alice.collection('socialPosts').doc('pending').get());
    await assertFails(bob.collection('socialPosts').doc('approved').get());
    await assertFails(bob.collection('socialPosts').doc('pending').get());
    await assertFails(anonymous.collection('socialPosts').doc('approved').get());
  });

  it('denies public post lists even with an approved filter', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('pending1').set(socialPostData('author', 'pending'));
      await db.collection('socialPosts').doc('approved1').set(socialPostData('author', 'approved'));
    });

    const db = auth('bob', 'bob@example.test').firestore();
    await assertFails(db.collection('socialPosts')
      .where('moderationStatus', '==', 'approved').get());
    await assertFails(db.collection('socialPosts').get());
  });

  it('limits reel direct reads to the UID owner and denies public reads', async () => {
    await seed(async db => {
      await db.collection('socialReels').doc('pending').set(socialReelData('alice', 'pending'));
      await db.collection('socialReels').doc('approved').set(socialReelData('author', 'approved'));
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const anonymous = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(alice.collection('socialReels').doc('pending').get());
    await assertFails(bob.collection('socialReels').doc('approved').get());
    await assertFails(anonymous.collection('socialReels').doc('approved').get());
  });

  it('denies public reel lists even with an approved filter', async () => {
    await seed(async db => {
      await db.collection('socialReels').doc('pending1').set(socialReelData('author', 'pending'));
      await db.collection('socialReels').doc('approved1').set(socialReelData('author', 'approved'));
    });

    const db = auth('bob', 'bob@example.test').firestore();
    await assertFails(db.collection('socialReels')
      .where('moderationStatus', '==', 'approved').get());
    await assertFails(db.collection('socialReels').get());
  });

  it('denies every social list while preserving owner direct get', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('alice-post').set(socialPostData('alice', 'pending'));
      await db.collection('socialPosts').doc('bob-post').set(socialPostData('bob', 'approved'));
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(alice.collection('socialPosts').doc('alice-post').get());
    await assertFails(alice.collection('socialPosts').where('uid', '==', 'alice').get());
    await assertFails(bob.collection('socialPosts').doc('alice-post').get());
    await assertFails(bob.collection('socialPosts').get());
  });

  it('hides legacy posts and reels without status from other users', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('legacy-post').set(socialPostData('alice'));
      await db.collection('socialReels').doc('legacy-reel').set(socialReelData('alice'));
    });

    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(alice.collection('socialPosts').doc('legacy-post').get());
    await assertSucceeds(alice.collection('socialReels').doc('legacy-reel').get());
    await assertFails(bob.collection('socialPosts').doc('legacy-post').get());
    await assertFails(bob.collection('socialReels').doc('legacy-reel').get());
  });

  it('denies anonymous social direct reads and lists during public projection migration', async () => {
    await seed(async db => { await db.collection('socialPosts').doc('approved').set(socialPostData('author', 'approved')); });
    const anonymous = testEnv.unauthenticatedContext().firestore();
    const author = auth('author', 'author@example.test').firestore();
    const other = auth('other', 'other@example.test').firestore();
    await assertFails(anonymous.collection('socialPosts').doc('approved').get());
    await assertFails(anonymous.collection('socialPosts').get());
    await assertFails(other.collection('socialPosts').doc('approved').get());
    await assertSucceeds(author.collection('socialPosts').doc('approved').get());
  });

  it('allows an owner to read an XP event and rejects another user', async () => {
    await seed(async db => {
      await db.collection('users').doc('alice').collection('xpEvents').doc('event1').set({
        event: 'browser_new_tab',
        reward: 1,
        eventId: 'event1',
        createdAt: timestamp()
      });
    });

    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const event = alice.collection('users').doc('alice').collection('xpEvents').doc('event1');

    await assertSucceeds(event.get());
    await assertFails(bob.collection('users').doc('alice')
      .collection('xpEvents').doc('event1').get());
  });

  it('keeps XP daily readable by its owner and all XP writes backend-only', async () => {
    await seed(async db => {
      const user = db.collection('users').doc('alice');
      await user.collection('xpEvents').doc('event1').set({
        event: 'browser_new_tab',
        reward: 1,
        eventId: 'event1',
        createdAt: timestamp()
      });
      await user.collection('xpDaily').doc('day1').set({
        counts: { browser_new_tab: 1 },
        updatedAt: timestamp()
      });
    });

    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const user = alice.collection('users').doc('alice');

    await assertSucceeds(user.collection('xpDaily').doc('day1').get());
    await assertFails(bob.collection('users').doc('alice')
      .collection('xpDaily').doc('day1').get());
    await assertFails(user.collection('xpEvents').doc('event2').set({
      event: 'browser_new_tab',
      points: 1,
      createdAt: timestamp()
    }));
    await assertFails(user.collection('xpEvents').doc('event1').update({ reward: 2 }));
    await assertFails(user.collection('xpDaily').doc('day2').set({
      counts: { browser_new_tab: 1 }
    }));
  });

  it('rejects a redeem claim without the matching reward', async () => {
    await seedRedeem();
    const db = auth('alice', 'alice@example.test').firestore();

    await assertFails(db.collection('redeemClaims').doc('globalcode').set({
      uid: 'alice',
      codeId: 'globalcode',
      scope: 'global',
      redeemedAt: timestamp()
    }));
  });

  it('rejects client-side global code claims and rewards while redemption is disabled', async () => {
    await seedRedeem();
    const db = auth('alice', 'alice@example.test').firestore();
    const code = db.collection('redeemCodes').doc('globalcode');
    const user = db.collection('users').doc('alice');
    const claim = db.collection('redeemClaims').doc('globalcode');

    await assertFails(db.runTransaction(async transaction => {
      const codeSnap = await transaction.get(code);
      const userSnap = await transaction.get(user);
      const claimSnap = await transaction.get(claim);
      assert.equal(codeSnap.exists, true);
      assert.equal(userSnap.exists, true);
      assert.equal(claimSnap.exists, false);

      transaction.set(claim, {
        uid: 'alice',
        codeId: 'globalcode',
        scope: 'global',
        redeemedAt: timestamp()
      });
      transaction.set(user, {
        orbs: 10,
        lastRedeemCode: 'globalcode',
        lastRedeemAt: timestamp()
      }, { merge: true });
    }));

    assert.equal((await user.get()).data().orbs, 0);
    assert.equal((await claim.get()).exists, false);
  });

  it('rejects a direct client mail write in the current worktree rules', async () => {
    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('mail').doc('mail1').set({
      to: 'alice@example.test',
      message: {
        subject: 'Test',
        text: 'Hello'
      }
    }));
  });

  it('denies social profile writes and non-owner profile reads', async () => {
    await seed(async db => seedSocialProfile(db, 'alice'));
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(alice.collection('socialProfiles').doc('alice').get());
    await assertFails(bob.collection('socialProfiles').doc('alice').get());
    await assertFails(alice.collection('socialProfiles').get());
    await assertFails(alice.collection('socialProfiles').doc('alice').update({ bio: 'Edited' }));
    await assertFails(alice.collection('socialProfiles').doc('alice').update({ username: 'Forged' }));
    await assertFails(alice.collection('socialProfiles').doc('alice').update({ avatar: 'https://example.test/a.png' }));
    await assertFails(bob.collection('socialProfiles').doc('bob').set({ uid: 'bob' }));
  });

  it('keeps NeoAI memory private to its owner and validates its shape', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const memory = alice.collection('neoAiMemory').doc('alice');

    await assertSucceeds(memory.set({
      uid: 'alice',
      summary: 'Prefers concise answers',
      updatedAt: timestamp()
    }));
    await assertSucceeds(memory.get());
    await assertSucceeds(memory.update({
      summary: 'Prefers Polish',
      updatedAt: timestamp()
    }));
    await assertFails(memory.update({
      summary: 'x'.repeat(10001),
      updatedAt: timestamp()
    }));
    await assertFails(memory.update({
      unexpected: true,
      updatedAt: timestamp()
    }));
    await assertFails(bob.collection('neoAiMemory').doc('alice').get());
    await assertFails(bob.collection('neoAiMemory').doc('alice').set({
      uid: 'alice',
      summary: 'Stolen',
      updatedAt: timestamp()
    }));
  });

  it('allows only the owner to create, list, read and update NeoAI chats', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const chat = alice.collection('neoAiChats').doc('chat1');
    const data = {
      uid: 'alice',
      title: 'New chat',
      pinned: false,
      createdAt: timestamp(),
      updatedAt: timestamp()
    };

    await assertSucceeds(chat.set(data));
    await assertSucceeds(alice.collection('neoAiChats').where('uid', '==', 'alice').get());
    await assertFails(bob.collection('neoAiChats').doc('chat1').get());
    await assertFails(bob.collection('neoAiChats').where('uid', '==', 'alice').get());
    await assertSucceeds(chat.update({ title: 'Renamed', pinned: true, updatedAt: timestamp() }));
    await assertFails(chat.update({ uid: 'bob', updatedAt: timestamp() }));
    await assertFails(bob.collection('neoAiChats').doc('chat1').update({
      title: 'Stolen',
      updatedAt: timestamp()
    }));
  });

  it('protects NeoAI messages and enforces role, content and parent ownership', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const chat = alice.collection('neoAiChats').doc('chat1');
    await chat.set({
      uid: 'alice',
      title: 'New chat',
      pinned: false,
      createdAt: timestamp(),
      updatedAt: timestamp()
    });
    const messages = chat.collection('messages');

    await assertSucceeds(messages.doc('user1').set({
      uid: 'alice',
      role: 'user',
      content: 'Hello',
      createdAt: timestamp()
    }));
    await assertSucceeds(messages.doc('assistant1').set({
      uid: 'alice',
      role: 'assistant',
      content: 'Hello!',
      createdAt: timestamp()
    }));
    await assertFails(messages.doc('bad1').set({
      uid: 'alice',
      role: 'system',
      content: 'Invalid',
      createdAt: timestamp()
    }));
    await assertFails(bob.collection('neoAiChats').doc('chat1')
      .collection('messages').doc('user1').get());
    await assertFails(bob.collection('neoAiChats').doc('chat1')
      .collection('messages').doc('bad2').set({
        uid: 'bob',
        role: 'user',
        content: 'Injected',
        createdAt: timestamp()
      }));
    await assertSucceeds(messages.doc('user1').delete());
    await assertSucceeds(chat.delete());
  });

  it('denies author edits, moderation changes and deletes during social migration', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('post1').set(socialPostData('alice', 'approved'));
      await db.collection('socialReels').doc('reel1').set(socialReelData('alice', 'approved'));
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const admin = auth('admin', firstAdminEmail()).firestore();
    await assertSucceeds(alice.collection('socialPosts').doc('post1').get());
    await assertSucceeds(alice.collection('socialReels').doc('reel1').get());
    for (const db of [alice, admin]) {
      await assertFails(db.collection('socialPosts').doc('post1').update({ text: 'Edited', moderationStatus: 'pending' }));
      await assertFails(db.collection('socialReels').doc('reel1').update({ caption: 'Edited', moderationStatus: 'pending' }));
      await assertFails(db.collection('socialPosts').doc('post1').delete());
      await assertFails(db.collection('socialReels').doc('reel1').delete());
    }
  });

  it('denies public comment reads and lists but preserves owner direct get', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('approved').set(socialPostData('author', 'approved'));
      await db.collection('socialComments').doc('comment1').set({ uid: 'commenter', targetId: 'approved', type: 'post', text: 'Hello' });
    });
    const commenter = auth('commenter', 'commenter@example.test').firestore();
    const anonymous = testEnv.unauthenticatedContext().firestore();
    const other = auth('other', 'other@example.test').firestore();
    await assertSucceeds(commenter.collection('socialComments').doc('comment1').get());
    await assertFails(anonymous.collection('socialComments').doc('comment1').get());
    await assertFails(other.collection('socialComments').doc('comment1').get());
    await assertFails(commenter.collection('socialComments').get());
    await assertFails(commenter.collection('socialComments').doc('comment2').set({ uid: 'commenter', targetId: 'approved', type: 'post', text: 'New' }));
  });

  it('keeps banned author content private except for the owners direct UID read', async () => {
    await seed(async db => {
      await db.collection('socialProfiles').doc('author').set({ uid: 'author', banned: true });
      await db.collection('socialPosts').doc('post1').set(socialPostData('author', 'approved'));
    });
    const author = auth('author', 'author@example.test').firestore();
    const other = auth('other', 'other@example.test').firestore();
    const anonymous = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(author.collection('socialPosts').doc('post1').get());
    await assertFails(other.collection('socialPosts').doc('post1').get());
    await assertFails(anonymous.collection('socialPosts').doc('post1').get());
    await assertFails(author.collection('socialPosts').doc('post1').update({ text: 'Edited' }));
    await assertFails(author.collection('socialPosts').doc('post1').delete());
  });

  it('denies legacy reports, alerts and phishing events for every client', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const admin = auth('admin', firstAdminEmail()).firestore();
    await assertFails(alice.collection('reports').doc('report1').set({ text: 'Report', user: 'alice@example.test', date: timestamp() }));
    await assertFails(alice.collection('reports').doc('report1').get());
    await assertFails(admin.collection('reports').doc('report1').delete());
    await assertFails(alice.collection('alerts').doc('alert1').set({ email: 'alice@example.test', type: 'security', description: 'Alert', timestamp: timestamp() }));
    await assertFails(admin.collection('alerts').doc('alert1').get());
    await assertFails(alice.collection('phishingTrainingEvents').doc('event1').set({ event: 'training_link_opened', email: 'alice@example.test', createdAt: timestamp(), page: 'phishing' }));
    await assertFails(admin.collection('phishingTrainingEvents').doc('event1').get());
  });

  it('denies every legacy Tic Tac Toe read and write', async () => {
    await seed(async db => { await db.collection('ticTacToeInvites').doc('invite1').set({ from: 'alice@example.test', to: 'bob@example.test', status: 'accepted' }); });
    const contexts = [auth('alice', 'alice@example.test').firestore(), auth('bob', 'bob@example.test').firestore(), auth('admin', firstAdminEmail()).firestore(), authWithLegacyClaim('new', 'alice@example.test').firestore()];
    for (const db of contexts) {
      await assertFails(db.collection('ticTacToeInvites').doc('invite1').get());
      await assertFails(db.collection('ticTacToeInvites').get());
      await assertFails(db.collection('ticTacToeInvites').doc('new').set({ from: 'alice@example.test', to: 'bob@example.test' }));
      await assertFails(db.collection('ticTacToeInvites').doc('invite1').update({ turn: 'X' }));
      await assertFails(db.collection('ticTacToeInvites').doc('invite1').delete());
    }
  });

  it('blocks client economy, parental control, visit streaks and forged receipts', async () => {
    await seed(async db => {
      await db.collection('users').doc('alice').set({
        email: 'alice@example.test',
        orbs: 100,
        bio: ''
      });
    });
    const db = auth('alice', 'alice@example.test').firestore();
    const user = db.collection('users').doc('alice');

    await assertSucceeds(user.update({ bio: 'Safe profile edit' }));
    await assertFails(user.update({ orbs: 500 }));
    await assertFails(user.update({ xpOneTime: { browser_first_sync: false } }));
    await assertFails(user.update({ parentalControl: { enabled: false } }));
    for (const change of [
      { premiumTrialUsed: true },
      { lastShopCoupon: 'client-forged' },
      { role: 'admin' },
      { customShopId: 'another-shop' }
    ]) {
      await assertFails(user.update(change));
    }
    await assertFails(user.update({
      neoVisitDate: '2026-01-01',
      neoVisitStreak: 99
    }));
    await assertFails(user.collection('purchaseReceipts').doc('forged').set({
      purchaseId: 'forged',
      uid: 'alice'
    }));

    const newbie = auth('newbie', 'newbie@example.test').firestore();
    await assertFails(newbie.collection('users').doc('newbie').set({
      email: 'newbie@example.test',
      orbs: 0,
      badges: ['administrator']
    }));
  });

  it('denies legacy chats and nested messages even for accepted relationships', async () => {
    const from = 'Alice__Ops@Example.Test', to = 'bob@example.test';
    const chatId = [from.toLowerCase(), to.toLowerCase()].sort().join('__');
    await seed(async db => {
      await db.collection('friendRequests').doc(chatId).set({ from, to, status: 'accepted', date: timestamp() });
      await db.collection('chats').doc(chatId).collection('messages').doc('old').set({ from, fromName: 'Alice', text: 'Old', date: timestamp() });
    });
    const contexts = [auth('alice', from).firestore(), auth('bob', to).firestore(), auth('charlie', 'charlie@example.test').firestore(), auth('admin', firstAdminEmail()).firestore(), authWithLegacyClaim('new', from).firestore()];
    for (const db of contexts) {
      const chat = db.collection('chats').doc(chatId);
      await assertFails(chat.get());
      await assertFails(chat.collection('messages').doc('old').get());
      await assertFails(chat.collection('messages').get());
      await assertFails(chat.collection('messages').doc('new').set({ from, fromName: 'Alice', text: 'New', date: timestamp() }));
      await assertFails(chat.collection('messages').doc('old').update({ text: 'Edited' }));
      await assertFails(chat.collection('messages').doc('old').delete());
    }
  });

  it('denies legacy chat and ban-record access while preserving UID-owned user reads', async () => {
    const from = 'alice@example.test', to = 'bob@example.test';
    const chatId = [from, to].sort().join('__');
    await seed(async db => {
      await db.collection('users').doc('alice').set({ email: from, bio: '' });
      await db.collection('chats').doc(chatId).collection('messages').doc('old').set({ from, text: 'Old', date: timestamp() });
      await db.collection('bannedUsers').doc(from).set({ reason: 'Test ban' });
    });
    const alice = auth('alice', from).firestore();
    await assertSucceeds(alice.collection('users').doc('alice').get());
    await assertFails(alice.collection('users').doc('alice').update({ orbs: 500 }));
    await assertFails(alice.collection('chats').doc(chatId).collection('messages').doc('old').get());
    await assertFails(alice.collection('chats').doc(chatId).collection('messages').doc('old').delete());
    await assertFails(alice.collection('bannedUsers').doc(from).get());
    await assertFails(alice.collection('bannedUsers').doc(from).delete());
  });

  it('denies legacy chat, ratings, reports and friends for banned and claiming users', async () => {
    const from = 'alice@example.test', to = 'bob@example.test';
    const chatId = [from, to].sort().join('__');
    await seed(async db => {
      await db.collection('socialProfiles').doc('alice').set({ uid: 'alice', banned: true });
      await db.collection('friendRequests').doc(chatId).set({ from, to, status: 'accepted' });
      await db.collection('chats').doc(chatId).set({});
    });
    const contexts = [auth('alice', from).firestore(), authWithLegacyClaim('alice', from).firestore(), auth('admin', firstAdminEmail()).firestore()];
    for (const db of contexts) {
      await assertFails(db.collection('chats').doc(chatId).get());
      await assertFails(db.collection('friendRequests').doc(chatId).get());
      await assertFails(db.collection('ratings').doc('rating1').set({ stars: 5, text: 'X', user: from, date: timestamp() }));
      await assertFails(db.collection('reports').doc('report1').set({ text: 'X', user: from, date: timestamp() }));
    }
  });

  it('does not let the owner demo branch bypass a NeoSocial ban', async () => {
    const email = firstAdminEmail();
    await seed(async db => {
      await db.collection('socialProfiles').doc('admin').set({
        uid: 'admin',
        banned: true
      });
    });
    const admin = auth('admin', email).firestore();
    await assertFails(admin.collection('socialPosts').doc('demo_post_001').set({
      demoContent: true,
      uid: 'neosocial_demo_user_1',
      moderationStatus: 'approved',
      text: 'Demo',
      likes: 0,
      comments: 0,
      createdAt: timestamp()
    }));
  });

  it('denies administrator writes while preserving public config reads', async () => {
    const email = firstAdminEmail();
    const admin = auth('admin', email).firestore();
    const claimed = authWithLegacyClaim('admin', email).firestore();
    for (const db of [admin, claimed]) {
      await assertFails(db.collection('config').doc('owner').set({ uid: 'admin-control' }));
      await assertSucceeds(db.collection('config').doc('owner').get());
      await assertFails(db.collection('bannedUsers').doc(email.toLowerCase()).delete());
      await assertFails(db.collection('announcements').doc('notice').set({ title: 'Notice', body: 'Body' }));
    }
  });

  it('keeps API key issuance and counters backend-only but allows owner revocation', async () => {
    await seed(async db => {
      await db.collection('api_keys').doc('key1').set({
        userId: 'alice',
        dailyLimit: 25,
        requestsToday: 2
      });
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const key = alice.collection('api_keys').doc('key1');

    await assertFails(alice.collection('api_keys').doc('key2').set({
      userId: 'alice',
      dailyLimit: 1000000
    }));
    await assertFails(key.update({ requestsToday: 0, dailyLimit: 1000000 }));
    await assertFails(bob.collection('api_keys').doc('key1').get());
    await assertSucceeds(key.delete());
  });

  it('disables forged notices, shop writes and unchecked orders', async () => {
    await seed(async db => {
      await db.collection('customShops').doc('shop1').set({
        shopId: 'shop1',
        ownerUid: 'alice',
        ownerEmail: 'legacy@example.test',
        name: 'Shop',
        products: [],
        productLimit: 25,
        createdAt: timestamp(),
        updatedAt: timestamp()
      });
    });
    const alice = auth('alice', 'alice@example.test').firestore();

    await assertFails(alice.collection('users').doc('bob').collection('announcements').doc('notice1').set({
      title: 'New chat message',
      body: 'alice@example.test sent you a message.',
      type: 'chat_message',
      from: 'alice@example.test',
      read: false,
      createdAt: timestamp()
    }));
    await assertSucceeds(alice.collection('customShops').doc('shop1').get());
    await assertFails(alice.collection('customShops').doc('shop1').update({ name: 'Changed' }));
    await assertFails(alice.collection('customShops').doc('shop2').set({ ownerUid: 'alice' }));
    await assertFails(alice.collection('customShopOrders').doc('order1').set({
      shopId: 'shop1',
      productId: 'missing',
      buyerUid: 'alice',
      quantity: 1,
      status: 'pending',
      createdAt: timestamp()
    }));
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertFails(bob.collection('customShops').doc('shop1').get());
    await assertFails(testEnv.unauthenticatedContext().firestore()
      .collection('customShops').doc('shop1').get());
    const admin = auth('admin', firstAdminEmail()).firestore();
    await assertFails(admin.collection('customShops').doc('shop1').get());
  });

  it('denies legacy support chats and nested messages for users and admins', async () => {
    await seed(async db => {
      await db.collection('supportChats').doc('chat1').set({ userEmail: 'alice@example.test', status: 'open' });
      await db.collection('supportChats').doc('chat1').collection('messages').doc('old').set({ from: 'alice@example.test', text: 'Old', date: timestamp() });
    });
    const contexts = [auth('alice', 'alice@example.test').firestore(), auth('bob', 'bob@example.test').firestore(), auth('admin', firstAdminEmail()).firestore(), authWithLegacyClaim('new', 'alice@example.test').firestore()];
    for (const db of contexts) {
      const chat = db.collection('supportChats').doc('chat1');
      await assertFails(chat.get());
      await assertFails(db.collection('supportChats').get());
      await assertFails(chat.collection('messages').doc('old').get());
      await assertFails(chat.collection('messages').get());
      await assertFails(chat.update({ status: 'closed' }));
      await assertFails(chat.collection('messages').doc('new').set({ from: 'alice@example.test', text: 'New', date: timestamp() }));
      await assertFails(chat.collection('messages').doc('old').delete());
    }
  });

  it('validates NeoAI feedback creation and prevents cross-user updates', async () => {
    await seed(async db => {
      await db.collection('neoAiFeedback').doc('feedback1').set({
        uid: 'alice',
        responseId: 'response1',
        vote: 'up',
        model: 'neoai-1',
        createdAt: timestamp()
      });
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();

    await assertSucceeds(alice.collection('neoAiFeedback').doc('feedback2').set({
      uid: 'alice',
      responseId: 'response2',
      vote: 'down',
      model: 'neoai-1',
      createdAt: timestamp()
    }));
    await assertFails(alice.collection('neoAiFeedback').doc('feedback3').set({
      uid: 'alice',
      responseId: 'response3',
      vote: 'up',
      model: 'neoai-1',
      admin: true
    }));
    await assertFails(bob.collection('neoAiFeedback').doc('feedback4').set({
      uid: 'alice',
      responseId: 'response4',
      vote: 'up',
      model: 'neoai-1'
    }));
    await assertFails(bob.collection('neoAiFeedback').doc('feedback1').update({
      uid: 'bob',
      vote: 'down'
    }));
    await assertFails(alice.collection('neoAiFeedback').doc('feedback1').update({
      vote: 'down'
    }));
  });

  it('validates browser device registration and inbox ownership', async () => {
    const aliceCode = 'dvAA-AAAA-AAAA-AAAA';
    const bobCode = 'dvBB-BBBB-BBBB-BBBB';
    const systemCode = 'dv00-0000-0000-0000';
    await seed(async db => {
      await db.collection('browserDevices').doc(aliceCode).set({ uid: 'alice', createdAt: timestamp() });
      await db.collection('browserDevices').doc(bobCode).set({ uid: 'bob', createdAt: timestamp() });
      await db.collection('browserDevices').doc(aliceCode).collection('inbox').doc('private').set({
        toUid: 'alice',
        text: 'Private',
        createdAt: timestamp()
      });
      await db.collection('browserDevices').doc(systemCode).collection('inbox').doc('global').set({
        kind: 'system',
        title: 'News',
        text: 'Update',
        createdAt: timestamp()
      });
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const anonymous = testEnv.unauthenticatedContext().firestore();

    await assertSucceeds(alice.collection('browserDevices').doc('dvCC-CCCC-CCCC-CCCC').set({
      uid: 'alice',
      createdAt: timestamp()
    }));
    await assertFails(alice.collection('browserDevices').doc('dvDD-DDDD-DDDD-DDDD').set({
      uid: 'bob',
      createdAt: timestamp()
    }));
    await assertFails(alice.collection('browserDevices').doc(systemCode).set({
      uid: 'alice',
      createdAt: timestamp()
    }));
    await assertSucceeds(alice.collection('browserDevices').doc(bobCode).get());
    await assertFails(bob.collection('browserDevices').get());

    const aliceInbox = alice.collection('browserDevices').doc(aliceCode).collection('inbox');
    const bobInbox = bob.collection('browserDevices').doc(aliceCode).collection('inbox');
    await assertSucceeds(aliceInbox.doc('private').get());
    await assertSucceeds(aliceInbox.get());
    await assertFails(bobInbox.doc('private').get());
    await assertFails(bobInbox.get());
    await assertFails(anonymous.collection('browserDevices').doc(aliceCode).collection('inbox').doc('private').get());
    await assertSucceeds(bob.collection('browserDevices').doc(systemCode).collection('inbox').doc('global').get());
  });

  it('prevents spoofed browser transfer messages', async () => {
    const aliceCode = 'dvAA-AAAA-AAAA-AAAA';
    const bobCode = 'dvBB-BBBB-BBBB-BBBB';
    const systemCode = 'dv00-0000-0000-0000';
    await seed(async db => {
      await db.collection('browserDevices').doc(aliceCode).set({ uid: 'alice', createdAt: timestamp() });
      await db.collection('browserDevices').doc(bobCode).set({ uid: 'bob', createdAt: timestamp() });
    });
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const bobInbox = alice.collection('browserDevices').doc(bobCode).collection('inbox');
    const valid = {
      fromUid: 'alice',
      fromCode: aliceCode,
      toUid: 'bob',
      toCode: bobCode,
      kind: 'text',
      title: 'Hello',
      text: 'Hi',
      url: '',
      createdAt: timestamp()
    };

    await assertSucceeds(bobInbox.doc('valid').set(valid));
    await assertFails(bobInbox.doc('spoofed-uid').set({ ...valid, fromUid: 'bob' }));
    await assertFails(bobInbox.doc('spoofed-device').set({ ...valid, fromCode: bobCode }));
    await assertFails(bobInbox.doc('spoofed-recipient').set({ ...valid, toUid: 'alice' }));
    await assertFails(bobInbox.doc('extra-field').set({ ...valid, admin: true }));
    await assertFails(bobInbox.doc('too-large').set({ ...valid, text: 'x'.repeat(20001) }));
    await assertFails(bob.collection('browserDevices').doc(bobCode).collection('inbox').doc('valid').update({ text: 'Changed' }));
    await assertFails(bob.collection('browserDevices').doc(aliceCode).collection('inbox').doc('wrong-path').set(valid));
    await assertFails(alice.collection('browserDevices').doc(systemCode).collection('inbox').doc('fake-system').set({
      ...valid,
      toUid: 'system',
      toCode: systemCode,
      kind: 'system'
    }));

    const reply = {
      ...valid,
      fromUid: 'bob',
      fromCode: bobCode,
      toUid: 'alice',
      toCode: aliceCode
    };
    const aliceInbox = bob.collection('browserDevices').doc(aliceCode).collection('inbox');
    await assertSucceeds(aliceInbox.doc('reply').set(reply));
    await assertFails(aliceInbox.doc('reply').delete());
    await assertSucceeds(alice.collection('browserDevices').doc(aliceCode).collection('inbox').doc('reply').delete());
    await assertSucceeds(bob.collection('browserDevices').doc(bobCode).collection('inbox').doc('valid').delete());
  });

  it('denies shared-email legacy records with and without matching claims', async () => {
    await seed(async db => {
      await db.collection('friendRequests').doc('relation').set({ from: 'victim@example.test', to: 'friend@example.test', status: 'accepted' });
      await db.collection('chats').doc('relation').collection('messages').doc('old').set({ from: 'victim@example.test', text: 'Old' });
      await db.collection('supportChats').doc('support').set({ userEmail: 'victim@example.test' });
      await db.collection('supportChats').doc('support').collection('messages').doc('old').set({ from: 'victim@example.test', text: 'Old' });
      await db.collection('ticTacToeInvites').doc('invite').set({ from: 'victim@example.test', to: 'friend@example.test' });
      await db.collection('users').doc('impostor').set({ email: firstAdminEmail() });
    });
    const contexts = [
      auth('old', 'victim@example.test').firestore(), auth('new', 'victim@example.test').firestore(),
      authWithLegacyClaim('old', 'victim@example.test').firestore(), authWithLegacyClaim('new', 'victim@example.test').firestore(),
      auth('admin', firstAdminEmail()).firestore(), authWithLegacyClaim('impostor', firstAdminEmail()).firestore()
    ];
    for (const db of contexts) {
      await assertFails(db.collection('friendRequests').doc('relation').get());
      await assertFails(db.collection('friendRequests').get());
      await assertFails(db.collection('chats').doc('relation').get());
      await assertFails(db.collection('chats').doc('relation').collection('messages').doc('old').get());
      await assertFails(db.collection('supportChats').doc('support').get());
      await assertFails(db.collection('supportChats').doc('support').collection('messages').doc('old').get());
      await assertFails(db.collection('ticTacToeInvites').doc('invite').get());
      await assertFails(db.collection('ratings').doc('rating1').get());
    }
    const attack = contexts[3];
    await assertFails(attack.collection('friendRequests').doc('relation').update({ status: 'pending' }));
    await assertFails(attack.collection('friendRequests').doc('relation').delete());
    await assertFails(attack.collection('chats').doc('relation').collection('messages').doc('new').set({ from: 'victim@example.test', text: 'New' }));
    await assertFails(attack.collection('supportChats').doc('support').collection('messages').doc('new').set({ from: 'victim@example.test', text: 'New' }));
  });

  it('fail-closed identity gate blocks ban bypass through an email change', async () => {
    await seed(async db => {
      await db.collection('bannedUsers').doc('old@example.test').set({ reason: 'Test ban' });
    });
    const rating = {
      stars: 5,
      text: 'Valid rating',
      user: 'new@example.test',
      date: timestamp()
    };
    const legacy = auth('new', 'new@example.test').firestore();
    await assertFails(legacy.collection('ratings').doc('legacy').set(rating));

    const mismatched = testEnv.authenticatedContext('new', {
      email: 'new@example.test',
      email_verified: true,
      identity_version: 2,
      identity_email: 'old@example.test'
    }).firestore();
    await assertFails(mismatched.collection('ratings').doc('mismatched').set(rating));

    const reissued = authWithLegacyClaim('new', 'new@example.test', 'new@example.test').firestore();
    await assertFails(reissued.collection('ratings').doc('reissued').set(rating));
    await assertFails(reissued.collection('reports').doc('reissued').set({
      text: 'Report', user: 'new@example.test', date: timestamp()
    }));
  });

  it('locks mixed social profiles while preserving owner direct reads', async () => {
    await seed(async db => {
      await db.collection('socialProfiles').doc('victim').set({
        uid: 'victim',
        username: 'Victim',
        handle: 'victim',
        avatar: '',
        bio: 'private projection pending',
        banReason: 'moderation secret',
        banned: false,
        bannedAt: timestamp(),
        warnings: 2,
        verifiedBy: 'admin'
      });
    });
    const anonymous = testEnv.unauthenticatedContext().firestore();
    const owner = auth('victim', 'victim@example.test').firestore();
    const other = auth('other', 'other@example.test').firestore();
    await assertFails(anonymous.collection('socialProfiles').doc('victim').get());
    await assertFails(anonymous.collection('socialProfiles').get());
    await assertFails(other.collection('socialProfiles').doc('victim').get());
    await assertSucceeds(owner.collection('socialProfiles').doc('victim').get());
  });

  it('denies social publishing and comment impersonation during migration', async () => {
    await seed(async db => {
      await seedSocialProfile(db, 'attacker'); await seedSocialProfile(db, 'victim');
      await db.collection('socialPosts').doc('target').set(socialPostData('author', 'approved'));
    });
    const contexts = [auth('attacker', 'attacker@example.test').firestore(), authWithLegacyClaim('attacker', 'attacker@example.test').firestore()];
    for (const db of contexts) {
      await assertFails(db.collection('socialPosts').doc('forged').set({ ...socialPostData('attacker', 'pending'), username: 'Victim', handle: 'victim' }));
      await assertFails(db.collection('socialPosts').doc('valid').set(socialPostData('attacker', 'pending')));
      await assertFails(db.collection('socialComments').doc('forged-comment').set({ uid: 'attacker', username: 'Victim', handle: 'victim', avatar: '', verified: false, type: 'post', targetId: 'target', text: 'Forged', createdAt: timestamp() }));
    }
  });

  it('keeps default deny for an unknown collection', async () => {
    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('definitelyUnknown').doc('doc1').set({
      uid: 'alice'
    }));
  });
});
