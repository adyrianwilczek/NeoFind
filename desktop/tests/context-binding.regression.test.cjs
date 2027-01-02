const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
const silentConsole = { log() {}, info() {}, warn() {}, error() {} };

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing source start: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Missing source end: ${endMarker}`);
  return source.slice(start, end);
}

function evaluate(source, globals = {}, exportSource = '') {
  const context = vm.createContext({
    URL,
    console: silentConsole,
    setTimeout,
    clearTimeout,
    ...globals
  });
  vm.runInContext(source + '\n' + exportSource, context);
  return context;
}

function deferred() {
  let resolve;
  const promise = new Promise(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

function shopHarness(executeJavaScript) {
  const tabs = new Map();
  function addTab(id, initialUrl) {
    let currentUrl = initialUrl;
    const wc = {
      mainFrame: { url: currentUrl },
      isDestroyed: () => false,
      getURL: () => currentUrl,
      executeJavaScript: source => executeJavaScript(source, id)
    };
    const tab = { id, isPrivate: false, view: { webContents: wc } };
    tabs.set(id, tab);
    return {
      tab,
      wc,
      navigate(url) { currentUrl = url; wc.mainFrame.url = url; }
    };
  }
  const first = addTab(5, 'https://neofind.pl/app/');
  const second = addTab(6, 'https://app.neofind.pl/app/');
  const context = evaluate(
    section(main, 'const SHOP_BRIDGE_ORIGINS', 'async function awardNativeXp'),
    { tabs },
    'this.api = { ensureShopBridge, executeShopBridge, getShopBridgeContext };'
  );
  return { api: context.api, first, second };
}

describe('explicit Shop tab and account binding', () => {
  it('never falls back to an arbitrary signed-in tab', async () => {
    const calls = [];
    const harness = shopHarness(async (source, tabId) => {
      calls.push(tabId);
      return true;
    });

    const missing = await harness.api.ensureShopBridge();
    assert.equal(missing, null);
    assert.deepEqual(calls, [], 'a tab was inspected without an explicit tabId');
    await assert.rejects(() => harness.api.executeShopBridge('(async () => ({ ok: true }))()'), /Explicit/);
    assert.deepEqual(calls, [], 'executeShopBridge recovered a context without tabId');

    const selected = await harness.api.ensureShopBridge(6);
    assert.equal(selected.tabId, 6);
    assert.deepEqual(calls, [6, 6], 'the other signed-in tab was inspected');
  });

  it('revalidates the expected auth UID before and after page execution', async () => {
    const harness = shopHarness(async () => true);
    const auth = { currentUser: { uid: 'alice' } };
    const page = vm.createContext({
      location: { origin: 'https://app.neofind.pl' },
      window: { auth, db: {}, firebase: {} },
      auth,
      db: {},
      firebase: {}
    });
    harness.second.wc.executeJavaScript = source => vm.runInContext(source, page);
    const context = harness.api.getShopBridgeContext(harness.second.tab);

    await assert.rejects(() => harness.api.executeShopBridge(`(async () => {
      const uid = auth.currentUser.uid;
      await Promise.resolve();
      auth.currentUser = { uid: 'bob' };
      return { uid };
    })()`, context, 'alice'), /account changed during/);

    await assert.rejects(() => harness.api.executeShopBridge(
      '(async () => ({ ok: true }))()', context, 'alice'
    ), /account changed before/);

    auth.currentUser = { uid: 'alice' };
    const result = await harness.api.executeShopBridge(
      '(async () => ({ ok: true, uid: auth.currentUser.uid }))()', context, 'alice'
    );
    assert.equal(result.ok, true);
    assert.equal(result.uid, 'alice');
  });

  it('fails closed without a tab and never returns account data after an auth change', async () => {
    const source = section(main, 'async function getNativeShopState', 'async function buyNativeShopChest');
    let ensureCalls = 0;
    const missing = evaluate(source, {
      ensureShopBridge: async () => { ensureCalls += 1; return null; }
    }, 'this.api = { getNativeShopState };');
    const missingResult = await missing.api.getNativeShopState();
    assert.equal(missingResult.needsTab, true);
    assert.equal(ensureCalls, 0);

    const changed = evaluate(source, {
      ensureShopBridge: async tabId => ({ tabId, expectedOrigin: 'https://neofind.pl' }),
      executeShopBridge: async () => { throw new Error('NeoFind account changed during Shop read.'); }
    }, 'this.api = { getNativeShopState };');
    const changedResult = await changed.api.getNativeShopState(5, 'alice');
    assert.equal(changedResult.ok, false);
    assert.equal(changedResult.signedIn, false);
    assert.equal(changedResult.error, 'AUTH_CHANGED');
    assert.equal(Object.hasOwn(changedResult, 'orbs'), false);
    assert.equal(Object.hasOwn(changedResult, 'email'), false);
  });
});

describe('site security response binding', () => {
  it('rejects certificate results after a tab switch or navigation', async () => {
    const handlers = {};
    const ipcMain = { handle: (channel, callback) => { handlers[channel] = callback; } };
    const firstWc = {};
    const secondWc = {};
    const firstTab = { id: 1, view: { webContents: firstWc } };
    const secondTab = { id: 2, view: { webContents: secondWc } };
    let active = { tab: firstTab, url: 'https://one.example/' };
    let mode = 'switch';
    const context = evaluate(
      section(main, 'ipcMain.handle("browser:get-site-security"', 'ipcMain.handle("browser:set-site-permissions"'),
      {
        ipcMain,
        getActivePermissionOrigin: () => active,
        inspectHttpsCertificate: async () => {
          if (mode === 'switch') active = { tab: secondTab, url: 'https://two.example/' };
          if (mode === 'navigate') active = { tab: firstTab, url: 'https://one.example/changed' };
          return { valid: true, status: 'valid', subject: 'one.example' };
        }
      }
    );
    const inspect = handlers['browser:get-site-security'];
    assert.equal(typeof inspect, 'function');

    const switched = await inspect();
    assert.equal(switched.ok, false);
    assert.equal(switched.stale, true);
    assert.equal(Object.hasOwn(switched, 'details'), false);

    mode = 'same';
    active = { tab: firstTab, url: 'https://one.example/' };
    const current = await inspect();
    assert.equal(current.ok, true);
    assert.equal(current.tabId, 1);
    assert.equal(current.secure, true);

    mode = 'navigate';
    active = { tab: firstTab, url: 'https://one.example/' };
    const navigated = await inspect();
    assert.equal(navigated.ok, false);
    assert.equal(navigated.stale, true);
    assert.equal(context.URL instanceof Function, true);
  });

  it('ignores stale renderer responses and active-tab changes', async () => {
    const requests = [];
    const elements = {};
    const element = id => elements[id] || (elements[id] = { className: '', textContent: '' });
    const context = evaluate(
      'let siteSecurityGeneration = 0;\n' + section(renderer, 'async function refreshSiteSecurityStatus()', 'async function openSitePermissions()'),
      {
        window: {
          neoBrowser: {
            getSiteSecurityForActiveSite: () => {
              const request = deferred();
              requests.push(request);
              return request.promise;
            }
          }
        },
        document: { getElementById: element },
        lastTabsState: { activeTabId: 1 }
      },
      'this.api = { refreshSiteSecurityStatus };'
    );

    const first = context.api.refreshSiteSecurityStatus();
    const second = context.api.refreshSiteSecurityStatus();
    assert.equal(requests.length, 2);
    requests[1].resolve({
      ok: true,
      tabId: 1,
      certificate: 'valid',
      details: { subject: 'New result', validTo: '2030-01-01' }
    });
    await second;
    requests[0].resolve({
      ok: true,
      tabId: 1,
      certificate: 'invalid',
      details: { subject: 'Old result' }
    });
    await first;
    assert.equal(element('siteSecuritySubject').textContent, 'New result');
    assert.equal(element('siteSecurityConnection').textContent, 'Secure');

    const switched = context.api.refreshSiteSecurityStatus();
    context.lastTabsState = { activeTabId: 2 };
    requests[2].resolve({
      ok: true,
      tabId: 1,
      certificate: 'valid',
      details: { subject: 'Previous tab' }
    });
    await switched;
    assert.equal(element('siteSecuritySubject').textContent, 'Not checked');
    assert.notEqual(element('siteSecuritySubject').textContent, 'Previous tab');
  });
});

describe('renderer Shop request binding', () => {
  it('passes tab and UID, ignores stale reads, and clears auth mismatches', async () => {
    const calls = [];
    const requests = [];
    const rendered = [];
    const source =
      section(renderer, 'let nativeShopState = null;', 'const initialShopGeneration') + '\n' +
      section(renderer, 'async function refreshNativeShop()', 'function startNativeShopLoginPoll()');
    const context = evaluate(source, {
      window: {
        neoBrowser: {
          getShopState: (tabId, expectedUid) => {
            calls.push({ tabId, expectedUid });
            const request = deferred();
            requests.push(request);
            return request.promise;
          }
        }
      },
      setBrowserPremiumThemeAccess() {},
      setBrowserGoldThemeAccess() {},
      setNativeShopStatus() {},
      renderNativeShop: state => rendered.push(state),
      stopNativeShopLoginPoll() {},
      refreshNativeShopGifts: async () => {}
    }, `this.api = {
      refreshNativeShop,
      selectNativeShopTab,
      getTabId: () => nativeShopTabId,
      getUid: () => nativeShopExpectedUid
    };`);

    context.api.selectNativeShopTab(7);
    const aliceRead = context.api.refreshNativeShop();
    assert.equal(calls[0].tabId, 7);
    assert.equal(calls[0].expectedUid, '');
    requests[0].resolve({ ok: true, signedIn: true, tabId: 7, uid: 'alice' });
    await aliceRead;
    assert.equal(context.api.getUid(), 'alice');
    assert.equal(rendered[0].uid, 'alice');

    const staleRead = context.api.refreshNativeShop();
    assert.equal(calls[1].tabId, 7);
    assert.equal(calls[1].expectedUid, 'alice');
    context.api.selectNativeShopTab(8);
    requests[1].resolve({ ok: true, signedIn: true, tabId: 7, uid: 'alice' });
    assert.equal(await staleRead, null);
    assert.equal(rendered.length, 1, 'a stale account response rendered over the new tab');

    const bobRead = context.api.refreshNativeShop();
    assert.equal(calls[2].tabId, 8);
    assert.equal(calls[2].expectedUid, '');
    requests[2].resolve({ ok: true, signedIn: true, tabId: 8, uid: 'bob' });
    await bobRead;
    assert.equal(context.api.getUid(), 'bob');
    assert.equal(rendered[1].uid, 'bob');

    const changed = context.api.refreshNativeShop();
    assert.equal(calls[3].expectedUid, 'bob');
    requests[3].resolve({ ok: false, signedIn: false, error: 'AUTH_CHANGED', message: 'Account changed' });
    await changed;
    assert.equal(context.api.getTabId(), null);
    assert.equal(context.api.getUid(), '');
    assert.equal(rendered[2].error, 'AUTH_CHANGED');
  });
});
