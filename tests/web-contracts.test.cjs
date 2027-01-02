const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

function featureContext() {
  const alerts = [];
  const context = vm.createContext({
    window: { alert: message => alerts.push(message) },
    console: { log() {}, info() {}, warn() {}, error() {} }
  });
  vm.runInContext(section(
    index,
    '/* =========================================\n   NEOFIND FEATURE AVAILABILITY',
    '/* =========================\n   FIREBASE INIT'
  ), context);
  return { context, alerts };
}

describe('web backend availability contracts', () => {
  it('guards disabled features explicitly and leaves unknown features alone', () => {
    const { context, alerts } = featureContext();
    const features = context.window.NeoFindFeatures;
    assert.ok(Object.isFrozen(features));
    assert.equal(features.isDisabled('chatMedia'), true);
    assert.equal(features.isDisabled('future-feature'), false);
    assert.equal(features.guard('future-feature'), false);
    assert.equal(alerts.length, 0);
    assert.equal(features.guard('chatMedia'), true);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /Image and voice messages are temporarily unavailable/);
    assert.equal(features.isDisabled('legacyIdentity'), true);
    assert.match(features.message('legacyIdentity'), /account writes and administration/);
    assert.equal(features.guard('chatPresence', false), true);
    assert.equal(alerts.length, 1, 'silent guards must not alert');
  });

  it('returns before Firestore for every disabled shop and advancement operation', async () => {
    const sources = [
      section(index, 'async function claimReward', 'async function addOrbsToCloud'),
      section(index, 'async function addOrbsToCloud', 'function renderMissions'),
      section(index, 'async function buyOrbChest', 'function showOrbChestChances'),
      section(index, 'async function openOwnedOrbChest', 'function updateOwnerChestSection'),
      section(index, 'async function buyPremiumWithOrbs', 'async function buyGoldWithOrbs'),
      section(index, 'async function buyGoldWithOrbs', 'function openPremiumTrial'),
      section(index, 'function openPremiumTrial', 'function updatePremiumShopPricing'),
      section(index, 'async function redeemCode', 'async function redeemCodeFromPanel'),
      section(index, 'window.sendOrbsToUser', '\n</script>'),
      section(index, 'async function grantNeoAdvancementForUser', 'async function trackNeoAdvancementProgress'),
      section(index, 'async function trackNeoAdvancementProgress', 'async function trackNeoAdvancementUnique'),
      section(index, 'async function trackNeoAdvancementUnique', 'function unlockNeoAdvancement'),
      section(index, 'async function loadNeoAdvancementNotices', 'auth.onAuthStateChanged')
    ];
    let backendCalls = 0;
    const backendCall = () => {
      backendCalls += 1;
      throw new Error('Disabled operation reached Firestore');
    };
    const context = vm.createContext({
      window: {
        NeoFindFeatures: {
          guard: () => true,
          isDisabled: () => true,
          message: () => 'Temporarily disabled'
        },
        alert() {}
      },
      db: { collection: backendCall, runTransaction: backendCall },
      auth: { currentUser: null },
      console: { log() {}, info() {}, warn() {}, error() {} }
    });
    vm.runInContext(sources.join('\n'), context);
    const cases = [
      ['claimReward', ['mission'], result => result === undefined],
      ['addOrbsToCloud', [10], result => result === false],
      ['buyOrbChest', ['normal'], result => result === false],
      ['openOwnedOrbChest', [], result => result === false],
      ['buyPremiumWithOrbs', [], result => result === false],
      ['buyGoldWithOrbs', [], result => result === false],
      ['openPremiumTrial', [], result => result === undefined],
      ['startPremiumTrial', [], result => result === false],
      ['redeemCode', ['CODE'], result => result.status === 'unavailable'],
      ['grantNeoAdvancementForUser', ['alice', 'badge'], result => result === false],
      ['trackNeoAdvancementProgress', ['stat'], result => result === 0],
      ['trackNeoAdvancementUnique', ['stat', 'key'], result => result === 0],
      ['loadNeoAdvancementNotices', [{ uid: 'alice' }], result => result === undefined]
    ];
    for (const [name, args, predicate] of cases) {
      assert.equal(typeof context[name], 'function', `${name} was not loaded`);
      const result = await context[name](...args);
      assert.ok(predicate(result), `${name} returned an unexpected value`);
    }
    assert.equal(typeof context.window.sendOrbsToUser, 'function');
    assert.equal(await context.window.sendOrbsToUser(), false);
    assert.equal(backendCalls, 0, 'a disabled operation reached Firestore');
  });

  it('does not trust or write forged economy state during synchronization', async () => {
    const source = section(index, 'async function syncUserEconomy', 'function isPremiumActive');
    let writes = 0;
    const values = new Map([
      ['userOrbs', '999999'],
      ['userPremium', 'true']
    ]);
    const localStorage = {
      getItem: key => values.has(key) ? values.get(key) : null,
      setItem: (key, value) => values.set(key, String(value))
    };
    const context = vm.createContext({
      window: {},
      userOrbs: 999999,
      PREMIUM_EMAILS: [],
      localStorage,
      renderMissions() {},
      console: { log() {}, info() {}, warn() {}, error() {} },
      db: {
        collection() {
          return {
            doc() {
              return {
                async get() { throw new Error('offline'); },
                async set() { writes += 1; },
                async update() { writes += 1; }
              };
            }
          };
        },
        async runTransaction() { writes += 1; }
      }
    });
    vm.runInContext(source, context);
    const result = await context.syncUserEconomy({ uid: 'alice', email: 'alice@example.test' });
    assert.equal(result.offline, true);
    assert.equal(result.orbs, 0);
    assert.equal(result.premium, false);
    assert.equal(result.gold, false);
    assert.equal(context.userOrbs, 0);
    assert.equal(values.get('userOrbs'), '0');
    assert.equal(values.get('userPremium'), 'false');
    assert.equal(writes, 0, 'economy synchronization attempted a client write');
  });

  it('renders global announcements directly without copies or resurrected tombstones', async () => {
    const personal = [
      { id: 'personal1', data: () => ({ title: 'Personal', body: 'Private', read: false, createdAt: 3 }) },
      { id: 'global_hidden', data: () => ({ title: 'Hidden copy', hidden: true, globalId: 'hidden', read: true, createdAt: 2 }) },
      { id: 'global_old', data: () => ({ title: 'Old copy', body: 'Keep read state', globalId: 'old', read: false, createdAt: 1 }) }
    ];
    const global = [
      { id: 'new', data: () => ({ title: 'Global <safe>', body: 'Public', createdAt: 4 }) },
      { id: 'hidden', data: () => ({ title: 'Should stay hidden', body: 'Hidden', createdAt: 5 }) },
      { id: 'old', data: () => ({ title: 'Server version', body: 'Do not duplicate', createdAt: 6 }) }
    ];
    const box = { innerHTML: '' };
    const badge = { textContent: '', style: {} };
    const context = vm.createContext({
      auth: { currentUser: { uid: 'alice', email: 'alice@example.test' } },
      isAdmin: () => false,
      window: { NeoFindFeatures: { message: () => 'Personal disabled' } },
      document: { getElementById: id => id === 'announcementsList' ? box : id === 'announcementBadge' ? badge : null },
      console: { log() {}, info() {}, warn() {}, error() {} },
      db: {
        collection(name) {
          if (name === 'announcements') return { get: async () => ({ docs: global }) };
          assert.equal(name, 'users');
          return {
            doc(uid) {
              assert.equal(uid, 'alice');
              return { collection: () => ({ get: async () => ({ docs: personal }) }) };
            }
          };
        },
        runTransaction() { throw new Error('Announcement rendering must not copy documents'); }
      }
    });
    vm.runInContext(
      section(index, 'function escapeHtml(str) {', '// karty wyników') + '\n' +
      section(index, 'function announcementDateValue', 'async function createUserAnnouncement') + '\n' +
      section(index, 'async function renderAnnouncements', 'async function deleteAnnouncement'),
      context
    );
    await context.renderAnnouncements();
    assert.match(box.innerHTML, /Personal disabled/);
    assert.match(box.innerHTML, /Personal/);
    assert.match(box.innerHTML, /Global &lt;safe&gt;/);
    assert.match(box.innerHTML, /Old copy/);
    assert.doesNotMatch(box.innerHTML, /Server version/);
    assert.doesNotMatch(box.innerHTML, /Should stay hidden/);
    assert.equal((box.innerHTML.match(/class="announcement-delete"/g) || []).length, 2);
    const directCard = box.innerHTML.split('<div class="announcement-card">').find(part => part.includes('Global &lt;safe&gt;'));
    assert.ok(directCard && !directCard.includes('announcement-delete'), 'direct global announcement must be read-only');
    assert.equal(badge.textContent, 2);
    const listener = section(index, 'function startAnnouncementListeners', 'function updateAnnouncementAdminMode');
    assert.doesNotMatch(listener, /runTransaction|transaction\.set/);
  });

  it('allows announcement creation only through the administrator client contract', async () => {
    const source = section(index, 'async function createUserAnnouncement', 'async function openAnnouncements');
    let writes = 0;
    const context = vm.createContext({
      auth: { currentUser: { uid: 'alice', email: 'alice@example.test' } },
      isAdmin: () => false,
      db: { collection() { writes += 1; throw new Error('unexpected write'); } }
    });
    vm.runInContext(source, context);
    const denied = await context.createUserAnnouncement('bob', { title: 'Forged' });
    assert.equal(denied.ok, false);
    assert.equal(denied.error, 'TEMPORARILY_DISABLED');
    assert.equal(writes, 0);

    let written;
    const sentinel = { server: true };
    const adminContext = vm.createContext({
      auth: { currentUser: { uid: 'admin', email: 'admin@example.test' } },
      isAdmin: () => true,
      firebase: { firestore: { FieldValue: { serverTimestamp: () => sentinel } } },
      db: {
        collection() {
          return {
            doc() {
              return {
                collection() {
                  return { add: async data => { written = data; writes += 1; } };
                }
              };
            }
          };
        }
      }
    });
    vm.runInContext(source, adminContext);
    const accepted = await adminContext.createUserAnnouncement('bob', { title: 'Valid', type: 'admin' });
    assert.equal(accepted.ok, true);
    assert.equal(written.title, 'Valid');
    assert.equal(written.createdAt, sentinel);
    assert.equal(written.read, false);
    const invalid = await adminContext.createUserAnnouncement('bob', 'wrong signature');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error, 'INVALID_ANNOUNCEMENT');
    assert.equal(writes, 1);
  });

  it('registers without rejected device writes while device approval is disabled', async () => {
    const sources = [
      section(index, 'const NEO_DEVICE_APPROVAL_ENABLED = false;', 'async function neoCheckDeviceApproval(user) {'),
      section(index, 'async function neoCheckDeviceApproval(user) {', 'window.register = function () {'),
      section(index, 'window.register = function () {', 'window.login = function () {')
    ];
    let backendCalls = 0;
    let verification = 0;
    let signOut = 0;
    let welcome = 0;
    const backendCall = () => {
      backendCalls += 1;
      throw new Error('Disabled device approval reached Firestore');
    };
    const fields = {
      regUser: { value: 'alice@example.test' },
      regPass: { value: 'correct horse battery staple' },
      acceptPolicy: { checked: true }
    };
    const alerts = [];
    const errors = [];
    const user = {
      uid: 'alice',
      async sendEmailVerification() { verification += 1; }
    };
    const context = vm.createContext({
      window: {
        alert: message => alerts.push(String(message)),
        NeoFindFeatures: { isDisabled: () => true }
      },
      document: { getElementById: id => fields[id] || null },
      auth: {
        currentUser: null,
        createUserWithEmailAndPassword: async () => ({ user }),
        signOut: async () => { signOut += 1; }
      },
      db: { collection: backendCall, runTransaction: backendCall },
      localStorage: { getItem: () => null, setItem() {} },
      navigator: { userAgent: '' },
      crypto: { randomUUID: () => 'device-id' },
      console: {
        log() {}, info() {}, warn() {},
        error: (...args) => errors.push(args.map(String).join(' '))
      },
      logAction() {},
      sendWelcomeEmail() { welcome += 1; },
      alert: message => alerts.push(String(message))
    });
    vm.runInContext(sources.join('\n'), context);

    assert.equal(await context.neoSetupInitialTrustedDevice(user), false);
    assert.equal(await context.renameConnectedDevice('device', 'Old name'), false);
    assert.equal(await context.disconnectConnectedDevice('device', 'Old name'), false);
    assert.equal(await context.neoSetDeviceApproval(user, 'device', 'approved'), false);
    assert.equal(context.neoRenderDeviceApprovalRequests({ docs: [] }, user), false);
    assert.equal(context.neoStartDeviceApprovalWatcher(user), false);
    assert.equal(await context.neoCheckDeviceApproval(user), true);
    context.window.register();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(verification, 1, 'registration did not send Firebase email verification');
    assert.equal(welcome, 1, 'registration did not finish its welcome step');
    assert.equal(signOut, 1, 'registration did not sign out the new user');
    assert.equal(backendCalls, 0, 'disabled device setup reached Firestore');
    assert.ok(alerts.some(message => message.includes('Account created!')), 'registration success was not reported');
    assert.ok(!alerts.some(message => message.includes('could not finish')), 'registration reported a disabled device setup as an error');
    assert.equal(errors.length, 0, errors.join('\n'));
  });

  it('does not write visit streaks while cloud advancements are disabled', async () => {
    let backendCalls = 0;
    const backendCall = () => {
      backendCalls += 1;
      throw new Error('Disabled visit streak reached Firestore');
    };
    const context = vm.createContext({
      window: { NeoFindFeatures: { isDisabled: feature => feature === 'advancements' } },
      db: { collection: backendCall, runTransaction: backendCall },
      console: { log() {}, info() {}, warn() {}, error() {} }
    });
    vm.runInContext(section(
      index,
      'async function recordNeoVisitStreak(user) {',
      'auth.onAuthStateChanged(async user => {'
    ), context);

    const result = await context.recordNeoVisitStreak({ uid: 'alice' });
    assert.equal(result.streak, 0);
    assert.equal(result.eligible, false);
    assert.equal(result.reason, 'TEMPORARILY_DISABLED');
    assert.equal(backendCalls, 0, 'disabled visit streak reached Firestore');
  });

  it('keeps Daily Chest disabled before listeners, reads, or transactions', async () => {
    const sources = [
      section(index, '    async function claimChestInCloud(user, reward) {', '    let chestBusy = false;'),
      section(index, '    window.openNeoDailyChest = async function () {', '    window.closeNeoChestReward = function () {'),
      section(index, '    function initDailyChest() {', '    if (\n        document.readyState === "loading"')
    ];
    let backendCalls = 0;
    let listeners = 0;
    let authListeners = 0;
    const backendCall = () => {
      backendCalls += 1;
      throw new Error('Disabled Daily Chest reached a backend or listener');
    };
    const chest = {
      style: { display: 'block' },
      addEventListener() { listeners += 1; },
      setAttribute(name, value) { this[name] = value; }
    };
    const context = vm.createContext({
      window: {
        NeoFindFeatures: {
          guard: () => true,
          isDisabled: feature => feature === 'shopActions',
          message: () => 'Temporarily disabled'
        }
      },
      document: { getElementById: id => id === 'neoDailyChest' ? chest : null },
      auth: {
        currentUser: { uid: 'alice' },
        onAuthStateChanged() { authListeners += 1; }
      },
      db: { collection: backendCall, runTransaction: backendCall },
      console: { log() {}, info() {}, warn() {}, error() {} }
    });
    vm.runInContext(sources.join('\n'), context);

    const claim = await context.claimChestInCloud({ uid: 'alice' }, { type: 'orbs', amount: 10 });
    assert.equal(claim.status, 'unavailable');
    assert.equal(claim.error, 'TEMPORARILY_DISABLED');
    assert.equal(await context.window.openNeoDailyChest(), false);
    context.initDailyChest();

    assert.equal(chest.style.display, 'none');
    assert.equal(chest['aria-disabled'], 'true');
    assert.equal(listeners, 0, 'Daily Chest registered a click listener');
    assert.equal(authListeners, 0, 'Daily Chest registered an Auth listener');
    assert.equal(backendCalls, 0, 'Daily Chest reached Firestore');
  });

  it('disables unavailable controls and removes active shop gift and manager writes', () => {
    assert.match(index, /id="neoEconomyDisabledNote"/);
    for (const id of [
      'generateApiKeyBtn', 'voiceBtn', 'chatFileBtn', 'neoFindTTTWithFriends',
      'neoAdventCalendarButton', 'neoBuyPremiumButton', 'neoBuyGoldButton',
      'neoPremiumTrialButton', 'redeemCodeInput', 'orbTransferEmail',
      'orbTransferAmount', 'orbChestOpenButton'
    ]) {
      const tag = index.match(new RegExp(`<[^>]+id="${id}"[^>]*>`));
      assert.ok(tag, `Missing control ${id}`);
      assert.match(tag[0], /\sdisabled(?:\s|=|>)/, `${id} must be disabled`);
    }
    assert.doesNotMatch(index, /db\.collection\(["']shopGifts["']\)/);
    assert.doesNotMatch(index, /db\.collection\(["']customShops["']\)/);
    assert.doesNotMatch(index, /customShopKey|nfShopSave/);
    assert.match(index, /Public shop pages are temporarily unavailable/);
    const chat = section(index, 'function openChat', 'function renderChatMessages');
    assert.doesNotMatch(chat, /lastSeen|typingListener|pendingRiskUrl/);
  });
});
