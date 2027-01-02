const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const silentConsole = { log() {}, info() {}, warn() {}, error() {} };

function section(start, end) {
  const startIndex = mainSource.indexOf(start);
  assert.notEqual(startIndex, -1, `Missing source start: ${start}`);
  const endIndex = mainSource.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `Missing source end: ${end}`);
  return mainSource.slice(startIndex, endIndex);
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

function announcementsHarness(getTransferInbox, executeJavaScript) {
  const tabs = new Map();
  const announcementsUrl = pathToFileURL(path.join(root, 'newtab.html')).href + '?view=announcements';
  let currentUrl = announcementsUrl;
  const wc = {
    mainFrame: { url: currentUrl },
    isDestroyed: () => false,
    getURL: () => currentUrl,
    executeJavaScript
  };
  const tab = { id: 11, internalAnnouncements: true, announcementsGeneration: 0, view: { webContents: wc } };
  tabs.set(tab.id, tab);
  const source = section('const HOME_URL', 'let mainWindow') +
    section('function setInternalAnnouncements', 'function readDownloadHistory');
  const context = evaluate(source, {
    path,
    __dirname: root,
    pathToFileURL,
    tabs,
    getTransferInbox,
    transferErrorMessage: error => String(error && error.message || error)
  }, 'this.api = { renderAnnouncementsInTab, isAnnouncementsPageUrl, ANNOUNCEMENTS_PAGE_URL };');
  return {
    api: context.api,
    tab,
    navigate(url) { currentUrl = url; wc.mainFrame.url = url; }
  };
}

describe('internal announcements navigation security', () => {
  it('does not render inbox data after navigation and clears the internal flag', async () => {
    const inbox = deferred();
    const executed = [];
    let inboxCalls = 0;
    const harness = announcementsHarness(() => { inboxCalls += 1; return inbox.promise; }, async source => { executed.push(source); });
    const rendering = harness.api.renderAnnouncementsInTab(harness.tab);
    assert.equal(inboxCalls, 1);
    harness.navigate('https://ordinary.example/');
    inbox.resolve({ ok: true, deviceCode: 'dv-secret', messages: [{ title: 'Private' }] });
    await rendering;
    assert.equal(executed.length, 0);
    assert.equal(harness.tab.internalAnnouncements, false);
  });

  it('requires the exact announcements URL and omits deviceCode from injected data', async () => {
    const executed = [];
    const harness = announcementsHarness(async () => ({
      ok: true,
      deviceCode: 'dv-secret',
      messages: [{ title: 'Hello' }]
    }), async source => { executed.push(source); });
    assert.equal(harness.api.isAnnouncementsPageUrl(harness.api.ANNOUNCEMENTS_PAGE_URL), true);
    assert.equal(harness.api.isAnnouncementsPageUrl(harness.api.ANNOUNCEMENTS_PAGE_URL + '&extra=1'), false);
    assert.equal(harness.api.isAnnouncementsPageUrl('https://ordinary.example/'), false);
    await harness.api.renderAnnouncementsInTab(harness.tab);
    assert.equal(executed.length, 1);
    assert.equal(executed[0].includes('location.href !== ' + JSON.stringify(harness.api.ANNOUNCEMENTS_PAGE_URL)), true);
    assert.equal(executed[0].includes('Hello'), true);
    assert.equal(executed[0].includes('dv-secret'), false);
    assert.equal(executed[0].includes('deviceCode'), false);
    assert.equal(harness.tab.internalAnnouncements, true);
  });

  it('cleans up state when navigation finishes during executeJavaScript', async () => {
    let harness;
    harness = announcementsHarness(async () => ({ ok: true, messages: [] }), async () => {
      harness.navigate('https://ordinary.example/after-execute');
    });
    await harness.api.renderAnnouncementsInTab(harness.tab);
    assert.equal(harness.tab.internalAnnouncements, false);
  });

  it('keeps about:announcements internal when loading and revokes it on a normal address', async () => {
    const calls = [];
    const tab = {
      internalAnnouncements: true,
      customNewTab: false,
      view: { webContents: {
        async loadFile(...args) { calls.push(['file', ...args]); },
        async loadURL(...args) { calls.push(['url', ...args]); }
      } }
    };
    const source = section('function setInternalAnnouncements', 'function syncAnnouncementsNavigation') +
      section('function loadAddressInTab', 'function makeNavigationErrorPage');
    const context = evaluate(source, {
      path,
      __dirname: root,
      normalizeAddress: value => value,
      isPermanentlyBlockedSite: () => false,
      isHttpUrl: value => /^https?:\/\//.test(value),
      getRiskReason: () => '',
      makePermanentBlockedPage: value => value,
      makeBlockedPage: value => value
    }, 'this.api = { loadAddressInTab };');
    await context.api.loadAddressInTab(tab, 'about:announcements');
    assert.equal(tab.internalAnnouncements, true);
    assert.equal(calls[0][0], 'file');
    assert.equal(calls[0][2].query.view, 'announcements');
    await context.api.loadAddressInTab(tab, 'https://ordinary.example/');
    assert.equal(tab.internalAnnouncements, false);
    assert.equal(calls[1][0], 'url');
    assert.match(mainSource, /const targetUrl = internalAnnouncements\s*\? "about:announcements"/);
  });
});

describe('shared navigation risk checks', () => {
  it('uses getRiskReason in the handler shared by navigate and redirect', () => {
    const loaded = [];
    const tab = { pendingRiskUrl: null, pendingRiskPageUrl: null, errorUrl: null, title: '', url: '' };
    let currentUrl = 'https://ordinary.example/';
    const wc = {
      getURL: () => currentUrl,
      async loadURL(url) { loaded.push(url); currentUrl = url; }
    };
    const source = section('function getRiskReason', 'function makePermanentBlockedPage') +
      section('const handleRiskNavigation', 'wc.on("will-redirect"');
    const context = evaluate(source, {
      tab,
      wc,
      syncAnnouncementsNavigation() {},
      isHttpUrl: value => typeof value === 'string' && /^https?:\/\//.test(value),
      isPermanentlyBlockedSite: () => false,
      makePermanentBlockedPage: value => 'permanent:' + value,
      makeBlockedPage: (value, reason) => 'blocked:' + reason + ':' + value
    }, 'this.api = { handleRiskNavigation };');
    let prevented = 0;
    const target = 'https://g00gle.com/';
    context.api.handleRiskNavigation({ preventDefault() { prevented += 1; } }, target, true);
    assert.equal(prevented, 1);
    assert.equal(tab.pendingRiskUrl, target);
    assert.equal(loaded.length, 1);
    assert.match(loaded[0], /^blocked:lookalike:/);

    context.api.handleRiskNavigation({ preventDefault() { prevented += 1; } }, target, true);
    assert.equal(prevented, 1, 'the exact blocked page must be able to confirm once');
    assert.equal(tab.pendingRiskUrl, null);
    assert.equal(tab.pendingRiskPageUrl, null);
    assert.equal(loaded.length, 1);

    tab.pendingRiskUrl = target;
    tab.pendingRiskPageUrl = loaded[0];
    currentUrl = 'https://attacker.example/';
    context.api.handleRiskNavigation({ preventDefault() { prevented += 1; } }, target, true);
    assert.equal(prevented, 2, 'a different page must not reuse the confirmation');
    assert.equal(loaded.length, 2);
    assert.equal(tab.pendingRiskUrl, target);
    const wiring = section('wc.on("will-redirect"', 'wc.on("did-fail-load"');
    assert.match(wiring, /wc\.on\("will-redirect", \(event, targetUrl\) => handleRiskNavigation/);
    assert.match(wiring, /wc\.on\("will-navigate"[\s\S]*handleRiskNavigation\(event, navigationUrl/);
  });
});

describe('NeoAI prompt handoff', () => {
  it('aborts after an origin change and targets only the exact NeoAI input', () => {
    let currentUrl = 'https://neofind.pl/?app=1';
    let finishLoad;
    const executed = [];
    const wc = {
      once(event, callback) { finishLoad = callback; },
      isDestroyed: () => false,
      getURL: () => currentUrl,
      executeJavaScript(source) { executed.push(source); return Promise.resolve(); }
    };
    const tab = { view: { webContents: wc } };
    const tabs = new Map([[1, tab]]);
    const context = evaluate(
      section('function openNeoAIWithPrompt', 'ipcMain.handle("sidebar:open-neoai"'),
      {
        HOME_URL: 'https://neofind.pl/?app=1',
        openTab: () => 1,
        tabs,
        setTimeout: callback => { callback(); return 1; }
      },
      'this.api = { openNeoAIWithPrompt };'
    );

    currentUrl = 'https://attacker.example/';
    context.api.openNeoAIWithPrompt('private selected text');
    finishLoad();
    assert.equal(executed.length, 0, 'prompt was injected after navigation to another origin');

    currentUrl = 'https://neofind.pl/?app=1';
    context.api.openNeoAIWithPrompt('private selected text');
    finishLoad();
    assert.equal(executed.length, 1);
    assert.match(executed[0], /location\.origin !== "https:\/\/neofind\.pl"/);
    assert.match(executed[0], /getElementById\("neoAiInput"\)/);
    assert.doesNotMatch(executed[0], /querySelectorAll|candidates/);
  });
});

describe('permission origin and decision binding', () => {
  it('rejects opaque and unsupported origins and recognizes only exact loopback hostnames', () => {
    const context = evaluate(section('function parsePermissionUrl', 'function readPermissionDecisions'), {
      tabs: new Map()
    }, 'this.api = { getPermissionOrigin, isSecurePermissionUrl };');
    for (const value of ['null', 'file:///C:/tmp/a', 'data:text/html,x', 'blob:https://example.test/id']) {
      assert.equal(context.api.getPermissionOrigin(value), '', value);
      assert.equal(context.api.isSecurePermissionUrl(value), false, value);
    }
    assert.equal(context.api.getPermissionOrigin('https://example.test/path'), 'https://example.test');
    assert.equal(context.api.isSecurePermissionUrl('https://example.test'), true);
    assert.equal(context.api.isSecurePermissionUrl('http://example.test'), false);
    assert.equal(context.api.isSecurePermissionUrl('http://localhost:8080'), true);
    assert.equal(context.api.isSecurePermissionUrl('http://127.0.0.1:8080'), true);
    assert.equal(context.api.isSecurePermissionUrl('http://[::1]:8080'), true);
    assert.equal(context.api.isSecurePermissionUrl('http://localhost.evil.test'), false);
    assert.equal(context.api.isSecurePermissionUrl('http://127.0.0.1.evil.test'), false);
  });

  it('binds a request to tabId, frame and expectedOrigin', () => {
    const tabs = new Map();
    const mainFrame = { url: 'https://a.example/form' };
    const wc = { mainFrame, frames: [mainFrame], isDestroyed: () => false };
    tabs.set(7, { id: 7, view: { webContents: wc } });
    const context = evaluate(section('function parsePermissionUrl', 'function readPermissionDecisions'), {
      tabs
    }, 'this.api = { getPermissionRequestContext, isPermissionRequestContextCurrent };');
    const request = context.api.getPermissionRequestContext(wc, {
      requestingUrl: 'https://a.example/form',
      isMainFrame: true
    });
    assert.equal(request.tabId, 7);
    assert.equal(request.expectedOrigin, 'https://a.example');
    assert.equal(context.api.isPermissionRequestContextCurrent(request), true);
    mainFrame.url = 'https://b.example/';
    assert.equal(context.api.isPermissionRequestContextCurrent(request), false);
    mainFrame.url = 'https://a.example/other';
    tabs.set(7, { id: 7, view: { webContents: {} } });
    assert.equal(context.api.isPermissionRequestContextCurrent(request), false);
    const handler = section('permissionRequestHandler =', 'session.defaultSession.setPermissionCheckHandler');
    assert.match(handler, /getPermissionRequestContext\(webContents, details\)/);
    assert.match(handler, /\.then\([\s\S]*isPermissionRequestContextCurrent\(requestContext\)/);
  });

  it('does not save modal values for site A after the active tab changes to site B', async () => {
    const handlers = new Map();
    const decisions = {};
    let current;
    let writes = 0;
    let reloadsA = 0;
    const tabA = { id: 1, view: { webContents: { async reload() { reloadsA += 1; } } } };
    const tabB = { id: 2, view: { webContents: { async reload() {} } } };
    current = { tab: tabA, origin: 'https://a.example', url: 'https://a.example/form' };
    const source = section('function parsePermissionUrl', 'function readPermissionDecisions') +
      section('ipcMain.handle("browser:get-site-permissions"', 'function recentSitesFilePath') +
      section('ipcMain.handle("browser:set-site-permissions"', 'ipcMain.handle("transfer:get-device-info"');
    evaluate(source, {
      tabs: new Map(),
      ipcMain: { handle(channel, listener) { handlers.set(channel, listener); } },
      activeSitePermissionsContext: null,
      getActivePermissionOrigin: () => current,
      readPermissionDecisions: () => decisions,
      getPermissionDecision: (origin, key) => decisions[origin + '|' + key] || null,
      permissionDecisionsPath: 'permissions.json',
      path,
      fsSync: { mkdirSync() {}, writeFileSync() { writes += 1; } }
    });
    const opened = handlers.get('browser:get-site-permissions')();
    assert.equal(opened.ok, true);
    current = { tab: tabB, origin: 'https://b.example', url: 'https://b.example/' };
    const rejected = await handlers.get('browser:set-site-permissions')(null, { camera: true });
    assert.equal(rejected.ok, false);
    assert.equal(writes, 0);
    assert.equal(Object.hasOwn(decisions, 'https://b.example|camera'), false);
    current = { tab: tabA, origin: 'https://a.example', url: 'https://a.example/form' };
    const saved = await handlers.get('browser:set-site-permissions')(null, { camera: true });
    assert.equal(saved.ok, true);
    assert.equal(decisions['https://a.example|camera'], 'allow');
    assert.equal(writes, 1);
    assert.equal(reloadsA, 1);
  });
});

describe('privacy regressions', () => {
  it('unblock removes both the blocked origin and its saved notifications deny', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neofind-main-security-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const origin = 'https://a.example';
    const handlers = new Map();
    let blockedRows = [origin];
    const source = section('function parsePermissionUrl', 'function getRiskReason') +
      section('ipcMain.handle("browser:blocked-notifications:unblock"', 'function openNeoAIWithPrompt');
    const context = evaluate(source, {
      tabs: new Map(),
      permissionDecisionsPath: path.join(directory, 'permission-decisions.json'),
      path,
      fsSync: fs,
      ipcMain: { handle(channel, listener) { handlers.set(channel, listener); } },
      getBlockedNotificationOrigins: () => blockedRows,
      saveBlockedNotificationOrigins(rows) { blockedRows = rows; return true; },
      mainWindow: null
    }, 'this.api = { savePermissionDecision, getPermissionDecision };');
    context.api.savePermissionDecision(origin, 'notifications', 'deny');
    assert.equal(context.api.getPermissionDecision(origin, 'notifications'), 'deny');
    const result = handlers.get('browser:blocked-notifications:unblock')(null, origin + '/path');
    assert.equal(result.ok, true);
    assert.equal(blockedRows.length, 0);
    assert.equal(context.api.getPermissionDecision(origin, 'notifications'), null);
    const stored = JSON.parse(fs.readFileSync(path.join(directory, 'permission-decisions.json'), 'utf8'));
    assert.equal(Object.hasOwn(stored, origin + '|notifications'), false);
  });

  it('never records private host/path/tabId, including late requests after tab removal', () => {
    const tabs = new Map();
    const source = section('const installedAdBlockSessions', 'function inspectHttpsCertificate');
    const context = evaluate(source, {
      tabs,
      mainWindow: null,
      isPermanentlyBlockedSite: () => false,
      adBlockHostRules: [/(^|\.)doubleclick\.net$/i],
      adBlockPathRules: /a^/
    }, 'this.api = { installAlwaysOnAdBlocker, getAdBlockStats, purgeBlockedAdRequestsForTab, privateAdBlockSessions, recentBlockedAdRequests };');
    function makeSession() {
      const session = { webRequest: { onBeforeRequest(_filter, callback) { session.callback = callback; } } };
      return session;
    }
    const privateSession = makeSession();
    context.api.privateAdBlockSessions.add(privateSession);
    context.api.installAlwaysOnAdBlocker(privateSession);
    const privateWc = { id: 99 };
    const privateTab = { id: 42, isPrivate: true, blockedAdCount: 0, view: { webContents: privateWc } };
    tabs.set(privateTab.id, privateTab);
    let cancel;
    privateSession.callback({ url: 'https://doubleclick.net/private/path', webContentsId: 99 }, result => { cancel = result.cancel; });
    assert.equal(cancel, true);
    assert.equal(context.api.getAdBlockStats().recent.length, 0);
    tabs.delete(privateTab.id);
    privateSession.callback({ url: 'https://doubleclick.net/late-private', webContentsId: 99 }, () => {});
    assert.equal(context.api.getAdBlockStats().recent.length, 0);

    const regularSession = makeSession();
    context.api.installAlwaysOnAdBlocker(regularSession);
    tabs.set(7, { id: 7, isPrivate: false, blockedAdCount: 0, view: { webContents: { id: 100 } } });
    regularSession.callback({ url: 'https://doubleclick.net/regular/path', webContentsId: 100 }, () => {});
    assert.equal(context.api.getAdBlockStats().recent.length, 1);
    assert.equal(context.api.getAdBlockStats().recent[0].tabId, 7);
    context.api.recentBlockedAdRequests.unshift({ url: 'private/path', host: 'private', tabId: 42 });
    context.api.purgeBlockedAdRequestsForTab(42);
    assert.equal(context.api.getAdBlockStats().recent.some(row => row.tabId === 42), false);
    assert.match(section('function closeTab', 'function activeContents'), /if \(tab\.isPrivate\) \{\s*purgeBlockedAdRequestsForTab\(tab\.id\)/);
  });

  it('blocks browser_new_domain before and during bridge acquisition when history is off', async () => {
    const state = { historySavingDisabled: true };
    let ensureCalls = 0;
    let executeCalls = 0;
    const context = evaluate(section('async function awardNativeXp', 'async function getNativeShopState'), {
      NATIVE_BACKEND_MUTATIONS_ENABLED: true,
      personalizationStore: { getState: () => state },
      ensureShopBridge: async () => { ensureCalls += 1; return null; },
      executeShopBridge: async () => { executeCalls += 1; return { awarded: false }; },
      crypto: { randomUUID: () => 'uuid' }
    }, 'this.api = { awardNativeXp };');
    const disabled = await context.api.awardNativeXp('browser_new_domain', 'domain_private_hostname');
    assert.equal(disabled.reason, 'HISTORY_SAVING_DISABLED');
    assert.equal(ensureCalls, 0);
    assert.equal(executeCalls, 0);

    state.historySavingDisabled = false;
    const racingContext = evaluate(section('async function awardNativeXp', 'async function getNativeShopState'), {
      NATIVE_BACKEND_MUTATIONS_ENABLED: true,
      personalizationStore: { getState: () => state },
      ensureShopBridge: async () => { state.historySavingDisabled = true; return null; },
      executeShopBridge: async () => { executeCalls += 1; return { awarded: true }; },
      crypto: { randomUUID: () => 'uuid' }
    }, 'this.api = { awardNativeXp };');
    const raced = await racingContext.api.awardNativeXp('browser_new_domain', 'domain_private_hostname');
    assert.equal(raced.reason, 'HISTORY_SAVING_DISABLED');
    assert.equal(executeCalls, 0);
    assert.match(section('wc.on("did-navigate"', 'wc.on("did-navigate-in-page"'), /!personalizationStore\.getState\(\)\.historySavingDisabled/);
  });
});

describe('external files and address bar', () => {
  function inputApi() {
    const source = section('function normalizeExternalFileArgument', 'let pendingExternalUrl') +
      section('function isLoopbackHostname', 'function isSecurePermissionUrl') +
      section('function normalizeHostPortAddress', 'function sendState');
    return evaluate(source, {
      path,
      pathToFileURL,
      require,
      fsSync: { existsSync: () => true, statSync: () => ({ isFile: () => true }) },
      isHttpUrl: value => typeof value === 'string' && (value.startsWith('http://') || value.startsWith('https://')),
      personalizationStore: { getState: () => ({ searchProvider: 'google' }) },
      buildSearchUrl: (_provider, query) => 'search:' + query,
      HOME_URL: 'https://neofind.pl/?app=1'
    }, 'this.api = { normalizeExternalFileArgument, externalFileArguments, normalizeAddress };').api;
  }

  it('handles quoted drive and UNC paths before URI schemes and escapes file URLs', () => {
    const api = inputApi();
    const slash = String.fromCharCode(92);
    const drive = `C:${slash}tmp${slash}a#b.html`;
    const quoted = `"C:${slash}tmp${slash}a b.html"`;
    const unc = `${slash}${slash}server${slash}share${slash}a.html`;
    assert.equal(api.normalizeExternalFileArgument(drive), pathToFileURL(path.resolve(drive)).href);
    assert.match(api.normalizeExternalFileArgument(drive), /a%23b\.html$/);
    assert.equal(api.normalizeExternalFileArgument(quoted), pathToFileURL(path.resolve(`C:${slash}tmp${slash}a b.html`)).href);
    assert.match(api.normalizeExternalFileArgument(quoted), /a%20b\.html$/);
    assert.equal(api.normalizeExternalFileArgument(unc), pathToFileURL(path.resolve(unc)).href);
    assert.match(api.normalizeExternalFileArgument(unc), /^file:\/\/server\/share\/a\.html$/);
    assert.equal(api.normalizeExternalFileArgument('https://example.test/a'), null);
    assert.equal(api.normalizeExternalFileArgument('web+foo1:test'), null);
  });

  it('does not treat the Electron entry script as a user-selected document', () => {
    const api = inputApi();
    assert.deepEqual(
      Array.from(api.externalFileArguments(['electron', 'C:/app/main.js', 'phase1'], false)),
      ['phase1']
    );
    assert.deepEqual(
      Array.from(api.externalFileArguments(['electron', '.', 'C:/tmp/document.html'], false)),
      ['C:/tmp/document.html']
    );
    assert.deepEqual(
      Array.from(api.externalFileArguments(['NeoFind.exe', 'C:/tmp/document.html'], true)),
      ['C:/tmp/document.html']
    );
    assert.deepEqual(Array.from(api.externalFileArguments(['NeoFind.exe'], true)), []);
  });

  it('normalizes host:port, localhost and IPv4 without treating them as URI schemes', () => {
    const api = inputApi();
    assert.equal(api.normalizeAddress('example.com:8080/path'), 'https://example.com:8080/path');
    assert.equal(api.normalizeAddress('localhost:8080/path'), 'http://localhost:8080/path');
    assert.equal(api.normalizeAddress('127.0.0.1:8080/path'), 'http://127.0.0.1:8080/path');
    assert.equal(api.normalizeAddress('[::1]:8080'), 'http://[::1]:8080/');
    assert.equal(api.normalizeAddress('localhost.evil.test:8080'), 'https://localhost.evil.test:8080/');
    assert.equal(api.normalizeAddress('https://example.test:8443/x'), 'https://example.test:8443/x');
    assert.equal(api.normalizeAddress('example.test'), 'https://example.test');
  });
});

describe('Shop bridge TOCTOU', () => {
  function shopHarness(executeJavaScript) {
    const tabs = new Map();
    let currentUrl = 'https://neofind.pl/app/';
    const wc = {
      mainFrame: { url: currentUrl },
      isDestroyed: () => false,
      getURL: () => currentUrl,
      executeJavaScript
    };
    const tab = { id: 5, isPrivate: false, view: { webContents: wc } };
    tabs.set(tab.id, tab);
    const context = evaluate(section('const SHOP_BRIDGE_ORIGINS', 'async function awardNativeXp'), {
      tabs
    }, 'this.api = { getShopBridgeOrigin, getShopBridgeContext, ensureShopBridge, executeShopBridge };');
    return {
      api: context.api,
      tab,
      wc,
      navigate(url) { currentUrl = url; wc.mainFrame.url = url; }
    };
  }

  it('accepts only exact HTTPS Shop origins', () => {
    const harness = shopHarness(async () => true);
    assert.equal(harness.api.getShopBridgeOrigin('https://neofind.pl/app/'), 'https://neofind.pl');
    assert.equal(harness.api.getShopBridgeOrigin('https://neofind.pl:444/app/'), '');
    assert.equal(harness.api.getShopBridgeOrigin('https://neofind.pl.evil.test/'), '');
    assert.equal(harness.api.getShopBridgeOrigin('https://user@neofind.pl/'), '');
  });

  it('stops ensureShopBridge when navigation happens during an await', async () => {
    let calls = 0;
    const harness = shopHarness(async () => {
      calls += 1;
      harness.navigate('https://evil.example/');
      return true;
    });
    const result = await harness.api.ensureShopBridge(harness.tab.id);
    assert.equal(result, null);
    assert.equal(calls, 1);
  });

  it('revalidates before and after execution and checks origin inside the page', async () => {
    let calls = 0;
    let executedSource = '';
    const harness = shopHarness(async source => {
      calls += 1;
      executedSource = source;
      return { ok: true };
    });
    const context = harness.api.getShopBridgeContext(harness.tab);
    const result = await harness.api.executeShopBridge('(async () => ({ ok: true }))()', context);
    assert.equal(result.ok, true);
    assert.equal(calls, 1);
    assert.match(executedSource, /location\.origin !== "https:\/\/neofind\.pl"/);

    harness.navigate('https://evil.example/');
    await assert.rejects(() => harness.api.executeShopBridge('(async () => ({ ok: true }))()', context));
    assert.equal(calls, 1);

    harness.navigate('https://neofind.pl/app/');
    const racingContext = harness.api.getShopBridgeContext(harness.tab);
    harness.wc.executeJavaScript = async () => {
      calls += 1;
      harness.navigate('https://evil.example/during');
      return { ok: true };
    };
    await assert.rejects(() => harness.api.executeShopBridge('(async () => ({ ok: true }))()', racingContext), /changed during/);
  });
});

describe('modal content visibility', () => {
  it('does not re-add the active view while a modal hid browser content', () => {
    const added = [];
    const removed = [];
    const view = {};
    const tabs = new Map([[1, { id: 1, view }]]);
    const mainWindow = { contentView: {
      addChildView(value) { added.push(value); },
      removeChildView(value) { removed.push(value); }
    } };
    const context = evaluate(section('function showActiveTab', 'function getTransferPayloadFromContext'), {
      mainWindow,
      tabs,
      activeTabId: 1,
      browserContentHidden: true,
      updateActiveBounds() {},
      sendState() {}
    }, 'this.api = { showActiveTab };');
    context.api.showActiveTab();
    assert.equal(added.length, 0);
    assert.equal(removed.length, 1);
    context.browserContentHidden = false;
    context.api.showActiveTab();
    assert.equal(added.length, 1);
    const ipc = section('ipcMain.on("browser:hide-content"', 'ipcMain.on("browser:set-bounds"');
    assert.match(ipc, /browserContentHidden = true/);
    assert.match(ipc, /browserContentHidden = false; showActiveTab\(\)/);
  });
});
