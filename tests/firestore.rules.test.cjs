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

  it('accepts a valid rating and rejects a non-numeric stars value', async () => {
    const db = auth('alice', 'alice@example.test').firestore();
    const rating = {
      stars: 5,
      text: 'Very good',
      user: 'alice@example.test',
      date: timestamp()
    };

    await assertSucceeds(db.collection('ratings').doc('rating1').set(rating));
    await assertFails(db.collection('ratings').doc('rating2').set({
      ...rating,
      stars: '5'
    }));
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
    assert.equal((await comment.get()).exists, false);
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

  it('allows an author to create a reel with pending moderation', async () => {
    await seed(async db => seedSocialProfile(db, 'alice'));
    const db = auth('alice', 'alice@example.test').firestore();
    await assertSucceeds(db.collection('socialReels').doc('pending1').set(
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

  it('accepts an atomic global code claim and reward', async () => {
    await seedRedeem();
    const db = auth('alice', 'alice@example.test').firestore();
    const code = db.collection('redeemCodes').doc('globalcode');
    const user = db.collection('users').doc('alice');
    const claim = db.collection('redeemClaims').doc('globalcode');

    await assertSucceeds(db.runTransaction(async transaction => {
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

    assert.equal((await user.get()).data().orbs, 10);
    assert.equal((await claim.get()).exists, true);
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

  it('keeps default deny for an unknown collection', async () => {
    const db = auth('alice', 'alice@example.test').firestore();
    await assertFails(db.collection('definitelyUnknown').doc('doc1').set({
      uid: 'alice'
    }));
  });
});
