const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'ui.html'), 'utf8');

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

function loadDisabledOperations() {
  const sources = [
    section(main, 'const NATIVE_BACKEND_MUTATIONS_ENABLED', 'async function awardNativeXp'),
    section(main, 'async function awardNativeXp', 'async function getNativeShopState'),
    section(main, 'async function buyNativeShopChest', 'async function sendNativeShopChestGift'),
    section(main, 'async function sendNativeShopChestGift', 'async function getNativeShopGifts'),
    section(main, 'async function getNativeShopGifts', 'async function claimNativeShopGift'),
    section(main, 'async function claimNativeShopGift', 'async function spinNativeShopSlotMachine'),
    section(main, 'async function spinNativeShopSlotMachine', 'async function buyNativeShopPremium'),
    section(main, 'async function buyNativeShopPremium', 'async function buyNativeShopGold'),
    section(main, 'async function buyNativeShopGold', 'async function redeemNativeShopCode'),
    section(main, 'async function redeemNativeShopCode', 'async function runNativeAdventCalendar'),
    section(main, 'async function runNativeAdventCalendar', 'ipcMain.handle("shop:advent-calendar"')
  ];
  let backendCalls = 0;
  const backendCall = () => {
    backendCalls += 1;
    throw new Error('Disabled operation reached the backend');
  };
  const context = vm.createContext({
    console: { log() {}, info() {}, warn() {}, error() {} },
    crypto: require('node:crypto'),
    executeShopBridge: backendCall,
    ensureShopBridge: backendCall,
    fetch: backendCall,
    personalizationStore: { getState: backendCall }
  });
  vm.runInContext(sources.join('\n'), context);
  return { context, backendCalls: () => backendCalls };
}

describe('disabled native backend contracts', () => {
  it('returns TEMPORARILY_DISABLED before any Firebase or Fetch operation', async () => {
    const { context, backendCalls } = loadDisabledOperations();
    const cases = [
      ['awardNativeXp', ['browser_new_tab'], result => result.awarded === false && result.reason === 'TEMPORARILY_DISABLED'],
      ['buyNativeShopChest', ['normal'], result => result.error === 'TEMPORARILY_DISABLED'],
      ['sendNativeShopChestGift', ['normal', 'friend@example.test', ''], result => result.error === 'TEMPORARILY_DISABLED'],
      ['getNativeShopGifts', [], result => result.error === 'TEMPORARILY_DISABLED' && Array.isArray(result.gifts) && result.gifts.length === 0],
      ['claimNativeShopGift', ['gift123456789'], result => result.error === 'TEMPORARILY_DISABLED'],
      ['spinNativeShopSlotMachine', [], result => result.error === 'TEMPORARILY_DISABLED'],
      ['buyNativeShopPremium', [], result => result.error === 'TEMPORARILY_DISABLED'],
      ['buyNativeShopGold', [], result => result.error === 'TEMPORARILY_DISABLED'],
      ['redeemNativeShopCode', ['CODE'], result => result.status === 'unavailable'],
      ['runNativeAdventCalendar', ['state', null], result => result.error === 'TEMPORARILY_DISABLED']
    ];
    for (const [name, args, predicate] of cases) {
      assert.equal(typeof context[name], 'function', `${name} was not loaded`);
      const result = await context[name](...args);
      assert.ok(predicate(result), `${name} returned an unexpected result: ${JSON.stringify(result)}`);
    }
    assert.equal(backendCalls(), 0, 'a disabled operation reached Firebase, Fetch or the shop bridge');
  });

  it('keeps account state read-only and hides mutation controls with an honest explanation', () => {
    const state = section(main, 'async function getNativeShopState', 'async function buyNativeShopChest');
    assert.doesNotMatch(state, /NATIVE_BACKEND_MUTATIONS_ENABLED/);
    assert.match(main, /const NATIVE_BACKEND_MUTATIONS_ENABLED = false/);
    assert.match(main, /shop:open-custom-shop[\s\S]*NATIVE_BACKEND_MUTATIONS_ENABLED/);
    assert.match(renderer, /NATIVE_SHOP_MUTATIONS_DISABLED = true/);
    assert.match(renderer, /NATIVE_SHOP_DISABLED_MESSAGE/);
    assert.match(ui, /id="nativeShopDisabledNote"/);
    for (const id of [
      'nativeShopBuyPremium',
      'nativeShopBuyGold',
      'slotMachineSpin',
      'nativeShopManageStore',
      'nativeShopRedeem'
    ]) {
      assert.ok(ui.includes(`id="${id}"`), `missing control ${id}`);
    }
    assert.match(ui, /native-shop-premium-buy hidden/);
    assert.match(ui, /native-shop-gold-buy hidden/);
    assert.match(ui, /slot-machine hidden/);
    assert.match(ui, /native-shop-grid hidden/);
    assert.match(ui, /native-shop-gifts hidden/);
    assert.match(ui, /native-shop-own-store hidden/);
    assert.match(ui, /native-shop-redeem hidden/);
  });
});
