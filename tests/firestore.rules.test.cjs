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

function firstAdminEmail() {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  const block = rules.match(/function isAdmin\(\) \{([\s\S]*?)\n    \}/);
  assert.ok(block, 'isAdmin block must exist');
  const email = block[1].match(/"([^"]+@[^"]+)"/);
  assert.ok(email, 'isAdmin must have a control administrator');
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

  it('keeps rating emails private to admins and validates rating creation', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const rating = {
      stars: 5,
      text: 'Very good',
      user: 'alice@example.test',
      date: timestamp()
    };

    await assertSucceeds(alice.collection('ratings').doc('rating1').set(rating));
    await assertFails(alice.collection('ratings').doc('rating2').set({
      ...rating,
      stars: '5'
    }));
    await assertFails(alice.collection('ratings').doc('rating3').set({
      ...rating,
      date: new Date()
    }));
    await assertFails(alice.collection('ratings').doc('rating1').get());
    await assertFails(alice.collection('ratings').get());
    await assertFails(bob.collection('ratings').doc('rating1').get());
    await assertFails(bob.collection('ratings').get());

    const admin = auth('admin', firstAdminEmail()).firestore();
    await assertSucceeds(admin.collection('ratings').doc('rating1').get());
    await assertSucceeds(admin.collection('ratings').get());
  });

  it('requires a pending friend request and lets only its recipient accept it', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const charlie = auth('charlie', 'charlie@example.test').firestore();
    const from = 'alice@example.test';
    const to = 'bob@example.test';
    const requestId = `${from}__${to}`;
    const request = alice.collection('friendRequests').doc(requestId);

    await assertFails(charlie.collection('friendRequests').doc('charlie@example.test__bob@example.test').set({
      from: 'charlie@example.test',
      to,
      status: 'accepted',
      date: timestamp()
    }));
    await assertSucceeds(request.set({
      from,
      to,
      status: 'pending',
      date: timestamp()
    }));
    await assertFails(request.update({ status: 'accepted' }));
    await assertSucceeds(bob.collection('friendRequests').doc(requestId).update({
      status: 'accepted'
    }));
  });

  it('commits a like and its counter together, then reverses both', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('post1').set({
        uid: 'author',
        likes: 0,
        comments: 0,
        moderationStatus: 'approved'
      });
    });

    const db = auth('alice', 'alice@example.test').firestore();
    const post = db.collection('socialPosts').doc('post1');
    const like = db.collection('socialLikes').doc('alice_post1');

    await assertFails(post.update({ likes: 1 }));
    await assertSucceeds(db.runTransaction(async transaction => {
      const likeSnap = await transaction.get(like);
      const postSnap = await transaction.get(post);
      assert.equal(likeSnap.exists, false);
      assert.equal(postSnap.exists, true);
      transaction.set(like, {
        uid: 'alice',
        postId: 'post1',
        type: 'post',
        createdAt: timestamp()
      });
      transaction.update(post, { likes: increment(1) });
    }));
    assert.equal((await post.get()).data().likes, 1);

    await assertSucceeds(db.runTransaction(async transaction => {
      const likeSnap = await transaction.get(like);
      const postSnap = await transaction.get(post);
      assert.equal(likeSnap.exists, true);
      assert.equal(postSnap.exists, true);
      transaction.delete(like);
      transaction.update(post, { likes: increment(-1) });
    }));
    assert.equal((await post.get()).data().likes, 0);
  });

  it('allows likes only on approved content from non-banned authors', async () => {
    await seed(async db => {
      for (const [id, moderationStatus, uid] of [
        ['pending', 'pending', 'author'],
        ['removed', 'removed', 'author'],
        ['banned', 'approved', 'bannedAuthor'],
        ['approved', 'approved', 'author']
      ]) {
        await db.collection('socialPosts').doc(id).set({
          uid,
          likes: 0,
          comments: 0,
          moderationStatus
        });
      }
      await db.collection('socialProfiles').doc('bannedAuthor').set({
        uid: 'bannedAuthor',
        banned: true
      });
      for (const [id, moderationStatus, uid] of [
        ['pending', 'pending', 'author'],
        ['banned', 'approved', 'bannedAuthor'],
        ['approved', 'approved', 'author']
      ]) {
        await db.collection('socialReels').doc(id).set({
          uid,
          likes: 0,
          comments: 0,
          moderationStatus
        });
      }
      await db.collection('socialPosts').doc('legacyPending').set({
        uid: 'author',
        likes: 1,
        comments: 0,
        moderationStatus: 'pending'
      });
      await db.collection('socialLikes').doc('alice_legacyPending').set({
        uid: 'alice',
        postId: 'legacyPending',
        type: 'post',
        createdAt: timestamp()
      });
    });

    const db = auth('alice', 'alice@example.test').firestore();
    const like = postId => db.runTransaction(async transaction => {
      const post = db.collection('socialPosts').doc(postId);
      const likeRef = db.collection('socialLikes').doc(`alice_${postId}`);
      transaction.set(likeRef, {
        uid: 'alice',
        postId,
        type: 'post',
        createdAt: timestamp()
      });
      transaction.update(post, { likes: increment(1) });
    });

    await assertFails(like('pending'));
    await assertFails(like('removed'));
    await assertFails(like('banned'));
    await assertSucceeds(like('approved'));

    const likeReel = reelId => db.runTransaction(async transaction => {
      const reel = db.collection('socialReels').doc(reelId);
      const likeRef = db.collection('socialLikes').doc(`alice_reel_${reelId}`);
      transaction.set(likeRef, {
        uid: 'alice',
        reelId,
        type: 'reel',
        createdAt: timestamp()
      });
      transaction.update(reel, { likes: increment(1) });
    });
    await assertFails(likeReel('pending'));
    await assertFails(likeReel('banned'));
    await assertSucceeds(likeReel('approved'));

    const legacyPost = db.collection('socialPosts').doc('legacyPending');
    const legacyLike = db.collection('socialLikes').doc('alice_legacyPending');
    await assertSucceeds(db.runTransaction(async transaction => {
      transaction.delete(legacyLike);
      transaction.update(legacyPost, { likes: increment(-1) });
    }));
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

  it('commits follow and both counters together, then reverses them on unfollow', async () => {
    await seed(async db => {
      await seedSocialProfile(db, 'alice');
      await seedSocialProfile(db, 'bob');
    });

    const db = auth('alice', 'alice@example.test').firestore();
    const follow = db.collection('socialFollows').doc('alice_bob');
    const own = db.collection('socialProfiles').doc('alice');
    const target = db.collection('socialProfiles').doc('bob');

    await assertFails(own.update({ following: 1, lastFollowId: 'alice_bob' }));
    await assertFails(follow.set({
      uid: 'alice',
      followerUid: 'alice',
      followingUid: 'bob',
      createdAt: timestamp()
    }));

    await assertSucceeds(db.runTransaction(async transaction => {
      const existing = await transaction.get(follow);
      const ownSnap = await transaction.get(own);
      const targetSnap = await transaction.get(target);
      assert.equal(existing.exists, false);
      assert.equal(ownSnap.exists, true);
      assert.equal(targetSnap.exists, true);

      transaction.set(follow, {
        uid: 'alice',
        followerUid: 'alice',
        followingUid: 'bob',
        createdAt: timestamp()
      });
      transaction.update(own, { following: increment(1), lastFollowId: 'alice_bob' });
      transaction.update(target, { followers: increment(1) });
    }));

    assert.equal((await own.get()).data().following, 1);
    assert.equal((await target.get()).data().followers, 1);

    await assertSucceeds(db.runTransaction(async transaction => {
      const existing = await transaction.get(follow);
      const ownSnap = await transaction.get(own);
      const targetSnap = await transaction.get(target);
      assert.equal(existing.exists, true);
      assert.equal(ownSnap.exists, true);
      assert.equal(targetSnap.exists, true);

      transaction.delete(follow);
      transaction.update(own, { following: increment(-1), lastFollowId: 'alice_bob' });
      transaction.update(target, { followers: increment(-1) });
    }));

    assert.equal((await own.get()).data().following, 0);
    assert.equal((await target.get()).data().followers, 0);
    assert.equal((await follow.get()).exists, false);
  });

  it('commits a comment and its counter together, then reverses them on delete', async () => {
    await seed(async db => {
      await seedSocialProfile(db, 'alice');
      await db.collection('socialPosts').doc('post1').set(socialPostData('author', 'approved'));
    });

    const db = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const post = db.collection('socialPosts').doc('post1');
    const comment = db.collection('socialComments').doc();

    await assertFails(post.update({ comments: 1, lastCommentId: 'missing' }));
    await assertSucceeds(db.runTransaction(async transaction => {
      const postSnap = await transaction.get(post);
      assert.equal(postSnap.exists, true);
      transaction.set(comment, {
        uid: 'alice',
        username: 'alice',
        handle: 'alice',
        avatar: '',
        verified: false,
        type: 'post',
        targetId: 'post1',
        text: 'Hello',
        createdAt: timestamp()
      });
      transaction.update(post, { comments: increment(1), lastCommentId: comment.id });
    }));

    assert.equal((await post.get()).data().comments, 1);
    assert.equal((await post.get()).data().lastCommentId, comment.id);
    await assertFails(bob.collection('socialComments').doc(comment.id).delete());

    await assertSucceeds(db.runTransaction(async transaction => {
      const commentSnap = await transaction.get(comment);
      const postSnap = await transaction.get(post);
      assert.equal(commentSnap.exists, true);
      assert.equal(postSnap.exists, true);
      transaction.delete(comment);
      transaction.update(post, { comments: increment(-1), lastCommentId: comment.id });
    }));

    assert.equal((await post.get()).data().comments, 0);
    await assertFails(comment.get());
    await seed(async db => {
      assert.equal((await db.collection('socialComments').doc(comment.id).get()).exists, false);
    });
  });

  it('allows an author to create a post with pending moderation', async () => {
    await seed(async db => seedSocialProfile(db, 'alice'));
    const db = auth('alice', 'alice@example.test').firestore();
    await assertSucceeds(db.collection('socialPosts').doc('pending1').set(
      socialPostData('alice', 'pending')
    ));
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

  it('limits direct post reads to approved content except the author own pending post', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('pending1').set(socialPostData('alice', 'pending'));
      await db.collection('socialPosts').doc('removed1').set(socialPostData('author', 'removed'));
      await db.collection('socialPosts').doc('approved1').set(socialPostData('author', 'approved'));
    });

    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(alice.collection('socialPosts').doc('pending1').get());
    await assertSucceeds(bob.collection('socialPosts').doc('approved1').get());
    await assertFails(bob.collection('socialPosts').doc('pending1').get());
    await assertFails(bob.collection('socialPosts').doc('removed1').get());
  });

  it('requires an approved filter on public post lists', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('pending1').set(socialPostData('author', 'pending'));
      await db.collection('socialPosts').doc('approved1').set(socialPostData('author', 'approved'));
    });

    const db = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(db.collection('socialPosts')
      .where('moderationStatus', '==', 'approved').get());
    await assertFails(db.collection('socialPosts').get());
  });

  it('limits direct reel reads to approved content except the author own pending reel', async () => {
    await seed(async db => {
      await db.collection('socialReels').doc('pending1').set(socialReelData('alice', 'pending'));
      await db.collection('socialReels').doc('removed1').set(socialReelData('author', 'removed'));
      await db.collection('socialReels').doc('approved1').set(socialReelData('author', 'approved'));
    });

    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(alice.collection('socialReels').doc('pending1').get());
    await assertSucceeds(bob.collection('socialReels').doc('approved1').get());
    await assertFails(bob.collection('socialReels').doc('pending1').get());
    await assertFails(bob.collection('socialReels').doc('removed1').get());
  });

  it('requires an approved filter on public reel lists', async () => {
    await seed(async db => {
      await db.collection('socialReels').doc('pending1').set(socialReelData('author', 'pending'));
      await db.collection('socialReels').doc('approved1').set(socialReelData('author', 'approved'));
    });

    const db = auth('bob', 'bob@example.test').firestore();
    await assertSucceeds(db.collection('socialReels')
      .where('moderationStatus', '==', 'approved').get());
    await assertFails(db.collection('socialReels').get());
  });

  it('allows an author own status list and requires approved filter for other viewers', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('alice-pending').set(socialPostData('alice', 'pending'));
      await db.collection('socialPosts').doc('alice-approved').set(socialPostData('alice', 'approved'));
      await db.collection('socialPosts').doc('bob-pending').set(socialPostData('bob', 'pending'));
    });

    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const ownSnapshot = await assertSucceeds(alice.collection('socialPosts')
      .where('uid', '==', 'alice').get());
    assert.equal(ownSnapshot.size, 2);

    const publicSnapshot = await assertSucceeds(bob.collection('socialPosts')
      .where('uid', '==', 'alice')
      .where('moderationStatus', '==', 'approved').get());
    assert.equal(publicSnapshot.size, 1);
    await assertFails(bob.collection('socialPosts').where('uid', '==', 'alice').get());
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

  it('allows anonymous approved reads but not pending reads or unfiltered lists', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('pending1').set(socialPostData('author', 'pending'));
      await db.collection('socialPosts').doc('approved1').set(socialPostData('author', 'approved'));
    });

    const db = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(db.collection('socialPosts').doc('approved1').get());
    await assertSucceeds(db.collection('socialPosts')
      .where('moderationStatus', '==', 'approved').get());
    await assertFails(db.collection('socialPosts').doc('pending1').get());
    await assertFails(db.collection('socialPosts').get());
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

  it('validates editable social profile fields while allowing legacy missing fields', async () => {
    await seed(async db => {
      await seedSocialProfile(db, 'alice');
      await db.collection('socialProfiles').doc('legacy').set({ uid: 'legacy' });
    });
    const db = auth('alice', 'alice@example.test').firestore();
    const profile = db.collection('socialProfiles').doc('alice');

    await assertFails(profile.update({ username: 'x'.repeat(41) }));
    await assertFails(profile.update({ handle: 'bad-handle' }));
    await assertFails(profile.update({ bio: 'x'.repeat(161) }));
    await assertSucceeds(profile.update({
      username: 'New Name',
      bio: 'Hello'
    }));
    await assertFails(profile.update({ handle: 'new_handle' }));

    const legacy = auth('legacy', 'legacy@example.test').firestore()
      .collection('socialProfiles').doc('legacy');
    await assertSucceeds(legacy.update({ bio: 'Legacy profile' }));
    await assertFails(legacy.update({ handle: 'legacy_handle' }));

    const newcomer = auth('newcomer', 'newcomer@example.test').firestore();
    await assertSucceeds(newcomer.collection('socialProfiles').doc('newcomer').set({
      uid: 'newcomer',
      username: 'Newcomer',
      followers: 0,
      following: 0,
      verified: false,
      warnings: 0,
      banned: false
    }));
    const other = auth('other', 'other@example.test').firestore();
    await assertFails(other.collection('socialProfiles').doc('other').set({
      uid: 'other',
      handle: 'duplicate',
      followers: 0,
      following: 0,
      verified: false,
      warnings: 0,
      banned: false
    }));

    const admin = auth('admin', firstAdminEmail()).firestore();
    await assertSucceeds(admin.collection('socialProfiles').doc('alice').update({
      handle: 'migrated_handle'
    }));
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

  it('returns author edits to pending moderation instead of allowing self-approval', async () => {
    await seed(async db => {
      await seedSocialProfile(db, 'alice');
      await db.collection('socialPosts').doc('post1').set(socialPostData('alice', 'approved'));
      await db.collection('socialReels').doc('reel1').set(socialReelData('alice', 'approved'));
    });
    const db = auth('alice', 'alice@example.test').firestore();
    const post = db.collection('socialPosts').doc('post1');
    const reel = db.collection('socialReels').doc('reel1');

    await assertFails(post.update({ text: 'Edited but still approved' }));
    await assertSucceeds(post.update({ text: 'Edited', moderationStatus: 'pending' }));
    assert.equal((await post.get()).data().moderationStatus, 'pending');
    await assertFails(post.update({ moderationStatus: 'approved' }));

    await assertFails(reel.update({ caption: 'Edited but still approved' }));
    await assertSucceeds(reel.update({ caption: 'Edited', moderationStatus: 'pending' }));
    assert.equal((await reel.get()).data().moderationStatus, 'pending');
    await assertFails(reel.update({ moderationStatus: 'approved' }));
  });

  it('allows comments only on approved targets and enforces the same rule on reads and lists', async () => {
    await seed(async db => {
      await db.collection('socialPosts').doc('approved').set(socialPostData('author', 'approved'));
      await db.collection('socialPosts').doc('pending').set(socialPostData('author', 'pending'));
      for (const targetId of ['approved', 'pending']) {
        await db.collection('socialComments').doc(`comment-${targetId}`).set({
          uid: 'commenter',
          username: 'commenter',
          handle: 'commenter',
          avatar: '',
          verified: false,
          type: 'post',
          targetId,
          text: 'Hello',
          createdAt: timestamp()
        });
      }
    });
    const anonymous = testEnv.unauthenticatedContext().firestore();
    const commenter = auth('commenter', 'commenter@example.test').firestore();

    await assertSucceeds(anonymous.collection('socialComments').doc('comment-approved').get());
    await assertFails(anonymous.collection('socialComments').doc('comment-pending').get());
    await assertSucceeds(commenter.collection('socialComments').doc('comment-pending').get());
    await assertSucceeds(anonymous.collection('socialComments')
      .where('type', '==', 'post')
      .where('targetId', '==', 'approved').get());
    await assertFails(anonymous.collection('socialComments')
      .where('type', '==', 'post')
      .where('targetId', '==', 'pending').get());

    const alice = auth('alice', 'alice@example.test').firestore();
    await seed(async db => seedSocialProfile(db, 'alice'));
    const comment = alice.collection('socialComments').doc('new-pending-comment');
    await assertFails(alice.runTransaction(async transaction => {
      transaction.set(comment, {
        uid: 'alice',
        username: 'alice',
        handle: 'alice',
        avatar: '',
        verified: false,
        type: 'post',
        targetId: 'pending',
        text: 'Not allowed',
        createdAt: timestamp()
      });
      transaction.update(alice.collection('socialPosts').doc('pending'), {
        comments: increment(1),
        lastCommentId: comment.id
      });
    }));
  });

  it('hides approved content from banned authors while preserving author access', async () => {
    await seed(async db => {
      await db.collection('users').doc('author').set({ email: 'author@example.test' });
      await db.collection('bannedUsers').doc('author@example.test').set({ reason: 'Test ban' });
      await db.collection('socialProfiles').doc('social').set({ uid: 'social', banned: true });
      await db.collection('socialPosts').doc('banned-email').set(socialPostData('author', 'approved'));
      await db.collection('socialPosts').doc('banned-social').set(socialPostData('social', 'approved'));
      await db.collection('socialPosts').doc('visible').set(socialPostData('visible', 'approved'));
    });
    const anonymous = testEnv.unauthenticatedContext().firestore();
    const author = auth('author', 'author@example.test').firestore();

    await assertSucceeds(anonymous.collection('socialPosts').doc('visible').get());
    await assertFails(anonymous.collection('socialPosts').doc('banned-email').get());
    await assertFails(anonymous.collection('socialPosts').doc('banned-social').get());
    await assertSucceeds(author.collection('socialPosts').doc('banned-email').get());
  });

  it('validates reports, security alerts and phishing training events', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();

    await assertSucceeds(alice.collection('reports').doc('report1').set({
      text: 'Valid report',
      user: 'alice@example.test',
      date: timestamp()
    }));
    await assertFails(alice.collection('reports').doc('report2').set({
      text: 'Spoofed report',
      user: 'bob@example.test',
      date: timestamp()
    }));
    await assertFails(alice.collection('reports').doc('report3').set({
      text: 'Client clock',
      user: 'alice@example.test',
      date: new Date()
    }));

    await assertSucceeds(alice.collection('alerts').doc('alert1').set({
      email: 'alice@example.test',
      type: 'TEST_EVENT',
      description: 'Valid alert',
      timestamp: timestamp()
    }));
    await assertFails(alice.collection('alerts').doc('alert2').set({
      email: 'bob@example.test',
      type: 'TEST_EVENT',
      description: 'Spoofed alert',
      timestamp: timestamp()
    }));

    await assertSucceeds(alice.collection('phishingTrainingEvents').doc('training1').set({
      event: 'training_link_opened',
      email: 'alice@example.test',
      createdAt: timestamp(),
      page: 'phishing'
    }));
    await assertFails(alice.collection('phishingTrainingEvents').doc('training2').set({
      event: 'training_link_opened',
      email: 'bob@example.test',
      createdAt: timestamp(),
      page: 'phishing'
    }));
    await assertFails(bob.collection('phishingTrainingEvents').doc('training1').get());
  });

  it('disables client-side Tic Tac Toe creation and moves', async () => {
    const alice = auth('alice', 'alice@example.test').firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    await assertFails(alice.collection('ticTacToeInvites').doc('invite1').set({
      from: 'alice@example.test',
      to: 'bob@example.test',
      status: 'pending',
      board: Array(9).fill(''),
      turn: 'X'
    }));

    await seed(async db => {
      await db.collection('ticTacToeInvites').doc('invite1').set({
        from: 'alice@example.test',
        to: 'bob@example.test',
        status: 'accepted',
        board: Array(9).fill(''),
        turn: 'X'
      });
    });
    await assertFails(alice.collection('ticTacToeInvites').doc('invite1').update({
      board: ['X', '', '', '', '', '', '', '', ''],
      turn: 'O',
      winner: 'X'
    }));
    await assertSucceeds(bob.collection('ticTacToeInvites').doc('invite1').get());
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

  it('requires an accepted relationship for chat and handles mixed-case __ addresses', async () => {
    const from = 'Alice__Ops@Example.Test';
    const to = 'bob@example.test';
    const chatId = [from.toLowerCase(), to.toLowerCase()].sort().join('__');
    const alice = auth('alice', from).firestore();
    const bob = auth('bob', to).firestore();
    const charlie = auth('charlie', 'charlie@example.test').firestore();
    const message = alice.collection('chats').doc(chatId).collection('messages').doc('message1');
    const messageData = () => ({
      from,
      fromName: 'Alice',
      text: 'Hello',
      date: timestamp()
    });

    await assertFails(message.set(messageData()));
    await seed(async db => {
      await db.collection('friendRequests').doc(chatId).set({
        from,
        to,
        status: 'pending',
        date: timestamp()
      });
    });
    await assertFails(message.set(messageData()));

    await seed(async db => {
      await db.collection('friendRequests').doc(chatId).update({ status: 'accepted' });
    });
    await assertSucceeds(message.set(messageData()));
    await assertSucceeds(bob.collection('chats').doc(chatId)
      .collection('messages').doc('message1').get());
    await assertFails(charlie.collection('chats').doc(chatId)
      .collection('messages').doc('message1').get());
    await assertFails(charlie.collection('chats').doc(chatId)
      .collection('messages').doc('message2').set({
        from: 'charlie@example.test',
        fromName: 'Charlie',
        text: 'Not a friend',
        date: timestamp()
      }));

    await assertFails(alice.collection('chats').doc(chatId).set({
      typing: { alice: true }
    }));
    await assertFails(message.update({ from: to }));
    await assertSucceeds(message.update({ text: 'Edited' }));
    await assertFails(bob.collection('chats').doc(chatId)
      .collection('messages').doc('message1').update({ text: 'Spoofed' }));
    await assertFails(alice.collection('chats').doc(chatId)
      .collection('messages').doc('media1').set({
        ...messageData(),
        imageUrl: 'https://example.test/private.png'
      }));
  });

  it('enforces bans on profile and chat writes without removing private read access', async () => {
    const from = 'alice@example.test';
    const to = 'bob@example.test';
    const chatId = [from, to].sort().join('__');
    await seed(async db => {
      await db.collection('users').doc('alice').set({ email: from, bio: '' });
      await db.collection('friendRequests').doc(chatId).set({
        from,
        to,
        status: 'accepted',
        date: timestamp()
      });
      await db.collection('chats').doc(chatId).collection('messages').doc('old').set({
        from,
        fromName: 'Alice',
        text: 'Old message',
        date: timestamp()
      });
      await db.collection('bannedUsers').doc(from).set({ reason: 'Test ban' });
    });
    const alice = auth('alice', from).firestore();
    const messages = alice.collection('chats').doc(chatId).collection('messages');

    await assertFails(alice.collection('users').doc('alice').update({ bio: 'Banned edit' }));
    await assertFails(messages.doc('new').set({
      from,
      fromName: 'Alice',
      text: 'Banned message',
      date: timestamp()
    }));
    await assertSucceeds(messages.doc('old').get());
    await assertSucceeds(messages.doc('old').delete());
  });

  it('applies a NeoSocial ban to chat, ratings, reports and friend requests', async () => {
    const from = 'alice@example.test';
    const to = 'bob@example.test';
    const chatId = [from, to].sort().join('__');
    await seed(async db => {
      await db.collection('users').doc('alice').set({ email: from, bio: '' });
      await db.collection('socialProfiles').doc('alice').set({
        uid: 'alice',
        banned: true
      });
      await db.collection('friendRequests').doc(chatId).set({
        from,
        to,
        status: 'accepted',
        date: timestamp()
      });
      await db.collection('chats').doc(chatId).collection('messages').doc('old').set({
        from,
        fromName: 'Alice',
        text: 'Old message',
        date: timestamp()
      });
    });
    const alice = auth('alice', from).firestore();
    const messages = alice.collection('chats').doc(chatId).collection('messages');

    await assertFails(alice.collection('users').doc('alice').update({ bio: 'Banned edit' }));
    await assertFails(messages.doc('new').set({
      from,
      fromName: 'Alice',
      text: 'Banned message',
      date: timestamp()
    }));
    await assertFails(alice.collection('ratings').doc('bannedRating').set({
      stars: 5,
      text: 'Banned rating',
      user: from,
      date: timestamp()
    }));
    await assertFails(alice.collection('reports').doc('bannedReport').set({
      text: 'Banned report',
      user: from,
      date: timestamp()
    }));
    await assertFails(alice.collection('friendRequests').doc(`${from}__charlie@example.test`).set({
      from,
      to: 'charlie@example.test',
      status: 'pending',
      date: timestamp()
    }));
    await assertSucceeds(messages.doc('old').get());

    const bob = auth('bob', to).firestore();
    await assertSucceeds(bob.collection('ratings').doc('controlRating').set({
      stars: 4,
      text: 'Control rating',
      user: to,
      date: timestamp()
    }));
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

  it('does not grant administrator rights to a banned administrator', async () => {
    const email = firstAdminEmail();
    const admin = auth('admin', email).firestore();
    const config = admin.collection('config').doc('owner');

    await assertSucceeds(config.set({ uid: 'admin-control' }));
    await seed(async db => {
      await db.collection('bannedUsers').doc(email.toLowerCase()).set({ reason: 'Test ban' });
    });
    await assertFails(config.update({ uid: 'blocked-change' }));
    await assertFails(admin.collection('bannedUsers').doc(email.toLowerCase()).delete());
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
    await assertSucceeds(admin.collection('customShops').doc('shop1').get());
  });

  it('validates support chat ownership, messages and close transitions', async () => {
    const aliceEmail = 'alice@example.test';
    const alice = auth('alice', aliceEmail).firestore();
    const bob = auth('bob', 'bob@example.test').firestore();
    const chat = alice.collection('supportChats').doc('chat1');
    const newChat = email => ({
      userEmail: email,
      userName: 'Alice',
      category: 'Account',
      subcategory: 'Login',
      status: 'open',
      createdAt: timestamp(),
      lastMessage: '',
      lastMessageDate: timestamp()
    });

    await assertSucceeds(chat.set(newChat(aliceEmail)));
    await assertFails(alice.collection('supportChats').doc('chat2').set(newChat('bob@example.test')));
    await assertFails(chat.update({ category: 'Changed' }));
    await assertSucceeds(chat.collection('messages').doc('message1').set({
      from: aliceEmail,
      fromName: 'Alice',
      text: 'Please help',
      date: timestamp()
    }));
    await assertFails(chat.collection('messages').doc('message2').set({
      from: aliceEmail,
      fromName: 'NeoFind Administration',
      text: 'Spoofed response',
      date: timestamp()
    }));
    await assertFails(bob.collection('supportChats').doc('chat1').collection('messages').doc('message3').set({
      from: 'bob@example.test',
      fromName: 'Bob',
      text: 'Not my chat',
      date: timestamp()
    }));
    await assertSucceeds(chat.update({
      lastMessage: 'Please help',
      lastMessageDate: timestamp()
    }));
    await assertSucceeds(chat.update({
      status: 'closed',
      closedAt: timestamp(),
      closedBy: aliceEmail
    }));
    await assertFails(chat.collection('messages').doc('message4').set({
      from: aliceEmail,
      fromName: 'Alice',
      text: 'After close',
      date: timestamp()
    }));

    const adminEmail = firstAdminEmail();
    const admin = auth('admin', adminEmail).firestore();
    const adminChat = admin.collection('supportChats').doc('chat1');
    await assertSucceeds(adminChat.get());
    await assertSucceeds(adminChat.collection('messages').doc('admin1').set({
      from: adminEmail,
      fromName: 'NeoFind Administration',
      text: 'Official response',
      date: timestamp()
    }));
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

  it('keeps default deny for an unknown collection', async () => {
    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('definitelyUnknown').doc('doc1').set({
      uid: 'alice'
    }));
  });
});
