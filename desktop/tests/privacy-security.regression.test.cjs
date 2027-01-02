const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(root, 'renderer.js'), 'utf8');
const silentConsole = { log() {}, info() {}, warn() {}, error() {} };

function section(start, end) {
  const startIndex = mainSource.indexOf(start);
  assert.notEqual(startIndex, -1, `Missing source start: ${start}`);
  const endIndex = mainSource.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `Missing source end: ${end}`);
  return mainSource.slice(startIndex, endIndex);
}

function rendererSection(start, end) {
  const startIndex = rendererSource.indexOf(start);
  assert.notEqual(startIndex, -1, `Missing renderer source start: ${start}`);
  const endIndex = rendererSource.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `Missing renderer source end: ${end}`);
  return rendererSource.slice(startIndex, endIndex);
}

function evaluate(source, globals = {}, exportSource = '') {
  const context = vm.createContext({
    URL,
    Buffer,
    process,
    console: silentConsole,
    setTimeout,
    clearTimeout,
    ...globals
  });
  vm.runInContext(source + '\n' + exportSource, context);
  return context;
}

function tempDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neofind-privacy-security-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function permissionOrigin(value) {
  try { return new URL(String(value || '')).origin; } catch { return ''; }
}

function vaultHarness(directory, options = {}) {
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: text => Buffer.from('neo:' + text, 'utf8'),
    decryptString(data) {
      const text = data.toString('utf8');
      if (!text.startsWith('neo:')) throw new Error('Invalid ciphertext');
      return text.slice(4);
    }
  };
  const tabs = new Map();
  const dialogCalls = [];
  const dialog = options.dialog || {
    async showMessageBox(_window, options) {
      dialogCalls.push(options);
      return { response: 1 };
    }
  };
  const context = evaluate(section('function readPasswordVaultResult', 'const blockedNotificationsPath'), {
    passwordVaultPath: path.join(directory, 'password-vault.json'),
    fsSync: options.fsSync || fs,
    path,
    crypto,
    safeStorage,
    tabs,
    mainWindow: null,
    passwordDialogOpen: false,
    dialog,
    getPermissionOrigin: permissionOrigin
  }, 'this.api = { readPasswordVaultResult, writePasswordVault, readVaultEntries, writeVaultEntries, saveCredentialEntry, verifyVaultPin, installCredentialCapture, readCredentialCandidate, handleCredentialCandidate, isCredentialCandidateContextCurrent };');
  return { api: context.api, context, safeStorage, tabs, dialogCalls, dialog };
}

function validVault(safeStorage, pin = '1234') {
  const pinSalt = crypto.randomBytes(16).toString('hex');
  return {
    version: 1,
    pinSalt,
    pinHash: crypto.scryptSync(pin, pinSalt, 32).toString('hex'),
    encryptedEntries: safeStorage.encryptString('[]').toString('base64')
  };
}

const candidate = {
  origin: 'https://a.example',
  url: 'https://a.example/login',
  title: 'Login',
  username: 'user',
  password: 'secret-password'
};

describe('password vault and credential capture', () => {
  it('round-trips entries but fails closed on bad ciphertext, damaged JSON and failed rename', async t => {
    const directory = tempDirectory(t);
    const harness = vaultHarness(directory);
    const vault = validVault(harness.safeStorage);
    assert.equal(harness.api.writePasswordVault(vault), true);
    assert.equal(harness.api.verifyVaultPin('1234', vault), true);
    const entry = { id: 'entry-1', ...candidate, savedAt: new Date().toISOString() };
    assert.equal(harness.api.writeVaultEntries([entry], vault), true);
    const stored = harness.api.readPasswordVaultResult();
    assert.equal(stored.ok, true);
    assert.equal(harness.api.readVaultEntries(stored.vault)[0].password, candidate.password);

    const vaultPath = path.join(directory, 'password-vault.json');
    const badCipher = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
    badCipher.encryptedEntries = Buffer.from('not-valid-ciphertext').toString('base64');
    fs.writeFileSync(vaultPath, JSON.stringify(badCipher, null, 2));
    const cipherBefore = fs.readFileSync(vaultPath, 'utf8');
    assert.equal(harness.api.saveCredentialEntry(candidate), false);
    assert.equal(fs.readFileSync(vaultPath, 'utf8'), cipherBefore);

    fs.writeFileSync(vaultPath, '{broken-json');
    const jsonBefore = fs.readFileSync(vaultPath, 'utf8');
    assert.equal(harness.api.readPasswordVaultResult().ok, false);
    assert.equal(harness.api.saveCredentialEntry(candidate), false);
    assert.equal(fs.readFileSync(vaultPath, 'utf8'), jsonBefore);

    fs.writeFileSync(vaultPath, JSON.stringify(vault, null, 2));
    const validBefore = fs.readFileSync(vaultPath, 'utf8');
    const failingFs = Object.create(fs);
    failingFs.renameSync = () => { throw new Error('Simulated rename failure'); };
    const failing = vaultHarness(directory, { fsSync: failingFs });
    assert.equal(failing.api.writePasswordVault({ ...vault, pinHash: '0'.repeat(64) }), false);
    assert.equal(fs.readFileSync(vaultPath, 'utf8'), validBefore);
    assert.equal(fs.readdirSync(directory).some(file => file.endsWith('.tmp')), false);
  });

  it('uses a secret-free console marker and never prompts for a private-tab candidate', async t => {
    const directory = tempDirectory(t);
    const harness = vaultHarness(directory);
    let injected;
    const wc = {
      isDestroyed: () => false,
      async executeJavaScript(source) { injected = source; }
    };
    harness.api.installCredentialCapture(wc);
    assert.ok(injected.includes('__neoFindTakeCredentialCandidate'));

    const listeners = {};
    const messages = [];
    class HTMLFormElement {
      querySelector(selector) {
        return selector === 'input[type="password"]' ? { value: candidate.password } : { value: candidate.username };
      }
    }
    const page = vm.createContext({
      window: {},
      document: { title: candidate.title, addEventListener(name, listener) { listeners[name] = listener; } },
      HTMLFormElement,
      location: { origin: candidate.origin, href: candidate.url },
      console: { info(message) { messages.push(message); } }
    });
    vm.runInContext(injected, page);
    listeners.submit({ target: new HTMLFormElement() });
    assert.deepEqual(messages, ['__NEOFIND_PASSWORD_CANDIDATE__']);
    assert.equal(messages.join('\n').includes(candidate.password), false);
    assert.equal(page.window.__neoFindTakeCredentialCandidate().password, candidate.password);
    assert.equal(page.window.__neoFindTakeCredentialCandidate(), null);

    const retrievalWc = { async executeJavaScript() { return candidate; } };
    assert.equal(await harness.api.readCredentialCandidate(retrievalWc, candidate.origin), candidate);
    assert.equal(await harness.api.readCredentialCandidate(retrievalWc, 'https://other.example'), null);

    const privateWc = { mainFrame: { url: candidate.url }, isDestroyed: () => false };
    const privateTab = { id: 1, isPrivate: true, view: { webContents: privateWc } };
    harness.tabs.set(privateTab.id, privateTab);
    harness.context.mainWindow = { isDestroyed: () => false, webContents: { send() {} } };
    harness.api.handleCredentialCandidate(candidate, privateTab);
    assert.equal(harness.dialogCalls.length, 0);

    const regularTab = { id: 2, isPrivate: false, view: { webContents: privateWc } };
    harness.tabs.set(regularTab.id, regularTab);
    harness.api.handleCredentialCandidate(candidate, regularTab);
    assert.equal(harness.dialogCalls.length, 1);
    assert.equal(mainSource.includes('pendingPasswordCandidate'), false);
    assert.match(section('wc.on("console-message"', 'wc.on("did-finish-load"'), /tab\.isPrivate[\s\S]*readCredentialCandidate/);
  });
});

describe('history and private-session persistence', () => {
  it('removes saved session URLs on opt-out and never restores them', async t => {
    const directory = tempDirectory(t);
    const sessionPath = path.join(directory, 'browser-session.json');
    const privateUrl = 'https://example.test/?token=secret';
    fs.writeFileSync(sessionPath, JSON.stringify({ tabs: [{ url: privateUrl, title: 'Secret' }], activeIndex: 0 }));
    const state = { historySavingDisabled: true };
    const wc = { getURL: () => privateUrl, getTitle: () => 'Secret', isDestroyed: () => false };
    const tab = { id: 1, isPrivate: false, isHomeTab: false, homePage: false, customNewTab: false, internalAnnouncements: false, url: privateUrl, title: 'Secret', pinned: false, view: { webContents: wc } };
    const tabs = new Map([[1, tab]]);
    const opened = [];
    const context = evaluate(section('function getSessionSnapshot', 'function normalizeHostPortAddress'), {
      tabs,
      activeTabId: 1,
      sessionSaveTimer: null,
      restoredSession: null,
      personalizationStore: { getState: () => state },
      app: { getPath: () => directory },
      fsSync: fs,
      fs: fsPromises,
      path,
      HOME_URL: 'https://neofind.pl/?app=1',
      isRestorableUrl: value => /^https?:\/\//.test(value) || String(value).startsWith('about:'),
      openTab: url => opened.push(url)
    }, 'this.api = { getSessionSnapshot, saveSessionSync, loadSavedSession, restoreSessionOrHome, removeSavedSession, getRestored: () => restoredSession };');

    const snapshot = context.api.getSessionSnapshot();
    assert.equal(snapshot.tabs.length, 0);
    assert.equal(snapshot.activeIndex, 0);
    await context.api.loadSavedSession();
    assert.equal(fs.existsSync(sessionPath), false);
    assert.equal(context.api.getRestored(), null);
    context.api.restoreSessionOrHome();
    assert.deepEqual(opened, ['https://neofind.pl/?app=1']);

    state.historySavingDisabled = false;
    context.api.saveSessionSync();
    assert.equal(fs.readFileSync(sessionPath, 'utf8').includes(privateUrl), true);
    state.historySavingDisabled = true;
    context.api.saveSessionSync();
    assert.equal(fs.existsSync(sessionPath), false);
  });

  it('does not inherit or save persistent permissions for private tabs', async () => {
    const decisions = { 'https://a.example|camera': 'allow' };
    let saves = 0;
    let blockedSaves = 0;
    const dialogOptions = [];
    const mainFrame = { url: 'https://a.example/form' };
    const wc = { mainFrame, frames: [mainFrame], isDestroyed: () => false };
    const tab = { id: 7, isPrivate: true, view: { webContents: wc } };
    const tabs = new Map([[7, tab]]);
    const context = evaluate(
      section('function parsePermissionUrl', 'function readPermissionDecisions') +
      section('const allowedPermissions', 'session.defaultSession.setPermissionCheckHandler'),
      {
        tabs,
        mainWindow: { isDestroyed: () => false, webContents: { send() {} } },
        browserLanguage: 'en',
        MANAGED_PERMISSION_KEYS: new Set(['camera', 'microphone', 'geolocation', 'notifications']),
        getPermissionDecision: (origin, key) => decisions[origin + '|' + key] || null,
        savePermissionDecision(origin, key, decision) { saves += 1; decisions[origin + '|' + key] = decision; return true; },
        getBlockedNotificationOrigins: () => [],
        saveBlockedNotificationOrigins() { blockedSaves += 1; return true; },
        dialog: { async showMessageBox(_window, options) { dialogOptions.push(options); return { response: 1, checkboxChecked: true }; } }
      },
      'this.api = { permissionCheckHandler, permissionRequestHandler };'
    );
    const details = { requestingUrl: mainFrame.url, isMainFrame: true, mediaTypes: ['video'] };
    assert.equal(context.api.permissionCheckHandler(wc, 'media', mainFrame.url, details), false);
    const privateResult = await new Promise(resolve => context.api.permissionRequestHandler(wc, 'media', resolve, details));
    assert.equal(privateResult, true);
    assert.equal(saves, 0);
    assert.equal(blockedSaves, 0);
    assert.equal(Object.hasOwn(dialogOptions[0], 'checkboxLabel'), false);

    tab.isPrivate = false;
    assert.equal(context.api.permissionCheckHandler(wc, 'media', mainFrame.url, details), true);
    for (const key of Object.keys(decisions)) delete decisions[key];
    const regularResult = await new Promise(resolve => context.api.permissionRequestHandler(wc, 'media', resolve, details));
    assert.equal(regularResult, true);
    assert.equal(saves, 1);
    assert.equal(dialogOptions[1].checkboxLabel.length > 0, true);

    decisions['https://a.example|clipboard-read'] = 'allow';
    const legacyDetails = { requestingUrl: mainFrame.url, isMainFrame: true };
    assert.equal(context.api.permissionCheckHandler(wc, 'clipboard-read', mainFrame.url, legacyDetails), false);
    const legacyResult = await new Promise(resolve => context.api.permissionRequestHandler(wc, 'clipboard-read', resolve, legacyDetails));
    assert.equal(legacyResult, true);
    assert.equal(saves, 1, 'unmanaged permission must not be persisted');
    assert.equal(Object.hasOwn(dialogOptions[2], 'checkboxLabel'), false);
    assert.equal((mainSource.match(/if \(tab\.isPrivate\) return \{ ok: false, message: "Private-tab permissions/g) || []).length, 2);
  });

  it('fails permission checks closed for unknown webContents even with a saved allow', () => {
    const decisions = { 'https://a.example|camera': 'allow' };
    const mainFrame = { url: 'https://a.example/form' };
    const knownWc = { mainFrame, frames: [mainFrame], isDestroyed: () => false };
    const unknownWc = { mainFrame, frames: [mainFrame], isDestroyed: () => false };
    const tab = { id: 7, isPrivate: false, view: { webContents: knownWc } };
    const context = evaluate(
      section('function parsePermissionUrl', 'function readPermissionDecisions') +
      section('const allowedPermissions', 'session.defaultSession.setPermissionCheckHandler'),
      {
        tabs: new Map([[7, tab]]),
        MANAGED_PERMISSION_KEYS: new Set(['camera', 'microphone', 'geolocation', 'notifications']),
        getPermissionDecision: (origin, key) => decisions[origin + '|' + key] || null,
        getBlockedNotificationOrigins: () => []
      },
      'this.api = { permissionCheckHandler };'
    );
    const details = { requestingUrl: mainFrame.url, isMainFrame: true, mediaTypes: ['video'] };
    assert.equal(context.api.permissionCheckHandler(knownWc, 'media', mainFrame.url, details), true);
    assert.equal(context.api.permissionCheckHandler(unknownWc, 'media', mainFrame.url, details), false);
    assert.equal(context.api.permissionCheckHandler(null, 'media', mainFrame.url, details), false);
  });

  it('clears legacy permission decisions when resetting a site', async t => {
    const directory = tempDirectory(t);
    const origin = 'https://a.example';
    const decisions = {
      'https://a.example|camera': 'allow',
      'https://a.example|clipboard-read': 'allow',
      'https://a.example|midi': 'deny',
      'https://a.example|fullscreen': 'allow',
      'https://a.example|pointerLock': 'allow'
    };
    const tab = { id: 8, isPrivate: false, view: { webContents: { async reload() {} } } };
    const handlers = new Map();
    evaluate(section('ipcMain.handle("browser:set-site-permissions"', 'ipcMain.handle("transfer:get-device-info"'), {
      getActivePermissionOrigin: () => ({ tab, origin, url: origin + '/form' }),
      activeSitePermissionsContext: { tabId: 8, expectedOrigin: origin },
      isSecurePermissionUrl: () => true,
      readPermissionDecisions: () => decisions,
      getPermissionDecision: (site, key) => decisions[site + '|' + key] || null,
      permissionDecisionsPath: path.join(directory, 'permission-decisions.json'),
      path,
      fsSync: fs,
      LEGACY_PERMISSION_KEYS: ['clipboard-read', 'midi', 'fullscreen', 'pointerLock'],
      ipcMain: { handle(channel, listener) { handlers.set(channel, listener); } }
    });
    const result = await handlers.get('browser:set-site-permissions')(null, {
      camera: null,
      microphone: null,
      geolocation: null,
      notifications: null
    });
    assert.equal(result.ok, true);
    for (const key of ['camera', 'clipboard-read', 'midi', 'fullscreen', 'pointerLock']) {
      assert.equal(Object.hasOwn(decisions, origin + '|' + key), false, key);
    }
  });

  it('warns on private executable downloads without writing download history', () => {
    const state = { historySavingDisabled: false };
    let historyWrites = 0;
    const context = evaluate(section('const installedDownloadSessions', 'function readPasswordVaultResult'), {
      app: { getPath: () => os.tmpdir() },
      path,
      fsSync: fs,
      crypto,
      personalizationStore: { getState: () => state },
      readDownloadHistory: () => [],
      writeDownloadHistory() { historyWrites += 1; return true; },
      sendDownloadHistory() {},
      mainWindow: null
    }, 'this.api = { installDownloadHandler };');

    function makeSession() {
      return { on(event, listener) { if (event === 'will-download') this.listener = listener; } };
    }
    function makeItem(privateItem) {
      return {
        dialog: null,
        getURL: () => 'https://a.example/setup.exe',
        getFilename: () => 'setup.exe',
        getSavePath: () => '',
        getTotalBytes: () => 100,
        getReceivedBytes: () => 0,
        setSaveDialogOptions(options) { this.dialog = options; },
        setSavePath() {},
        on() { if (privateItem) throw new Error('Private history listener attached'); },
        once() { if (privateItem) throw new Error('Private history listener attached'); }
      };
    }

    const privateSession = makeSession();
    context.api.installDownloadHandler(privateSession, true);
    const privateItem = makeItem(true);
    privateSession.listener({}, privateItem);
    assert.equal(privateItem.dialog.title, 'Save program file?');
    assert.equal(historyWrites, 0);

    const regularSession = makeSession();
    context.api.installDownloadHandler(regularSession, false);
    const regularItem = makeItem(false);
    regularSession.listener({}, regularItem);
    assert.equal(regularItem.dialog.title, 'Save program file?');
    assert.equal(historyWrites, 1);

    state.historySavingDisabled = true;
    const optedOutSession = makeSession();
    context.api.installDownloadHandler(optedOutSession, false);
    optedOutSession.listener({}, makeItem(false));
    assert.equal(historyWrites, 1);
    assert.equal(mainSource.includes('installDownloadHandler(wc.session, isPrivate)'), true);
    assert.equal(mainSource.includes('session.defaultSession.on("will-download"'), false);
  });
});

describe('transfer compose payload preservation', () => {
  it('preserves unchanged links and pages and converts only real edits to text', async () => {
    const sent = [];
    const input = { value: '' };
    const button = { disabled: false, textContent: '' };
    const status = { textContent: '' };
    const context = evaluate(rendererSection('async function submitTransfer', 'transferSendButton.addEventListener'), {
      pendingTransferPayload: null,
      transferTextInput: input,
      transferSendButton: button,
      transferStatus: status,
      transferCodeInput: { value: 'dvTest' },
      window: { neoBrowser: { async sendToOtherDevice(_code, payload) { sent.push(payload); return { ok: false, message: 'stop' }; } } },
      closeTransferCompose() {},
      setTimeout
    }, 'this.api = { submitTransfer, setPayload: value => { pendingTransferPayload = value; } };');

    for (const payload of [
      { kind: 'link', title: 'Link', text: 'https://a.example/', url: 'https://a.example/' },
      { kind: 'page', title: 'Page', text: 'https://a.example/page', url: 'https://a.example/page' }
    ]) {
      context.api.setPayload(payload);
      input.value = payload.text;
      await context.api.submitTransfer();
      assert.equal(sent.at(-1).kind, payload.kind);
      assert.equal(sent.at(-1).url, payload.url);
      assert.equal(sent.at(-1).text, payload.text);
    }

    context.api.setPayload({ kind: 'link', title: 'Link', text: 'https://a.example/', url: 'https://a.example/' });
    input.value = 'edited message';
    await context.api.submitTransfer();
    assert.equal(sent.at(-1).kind, 'text');
    assert.equal(sent.at(-1).text, 'edited message');
    assert.equal(sent.at(-1).url, '');

    const count = sent.length;
    input.value = '';
    await context.api.submitTransfer();
    assert.equal(sent.length, count);
    assert.match(status.textContent, /Enter a message/);
  });
});

describe('update and host canonicalization', () => {
  it('requires a downloaded update and disables automatic install on quit', () => {
    const listeners = {};
    const handlers = new Map();
    let installs = 0;
    const autoUpdater = {
      on(name, listener) { listeners[name] = listener; },
      quitAndInstall() { installs += 1; }
    };
    evaluate(section('autoUpdater.autoDownload', 'autoUpdater.on("error"'), {
      autoUpdater,
      app: { isPackaged: true },
      ipcMain: { handle(channel, listener) { handlers.set(channel, listener); } },
      sendUpdaterState() {},
      setTimeout: listener => listener()
    });
    const install = handlers.get('updater:install');
    assert.equal(autoUpdater.autoInstallOnAppQuit, false);
    assert.equal(install().ok, false);
    assert.equal(installs, 0);
    listeners['update-downloaded']({ version: '1.2.3' });
    assert.equal(install().ok, true);
    assert.equal(installs, 1);
    listeners['checking-for-update']();
    assert.equal(install().ok, false);
    assert.equal(installs, 1);
  });

  it('blocks advertising hosts with a trailing DNS dot', () => {
    const context = evaluate(section('const installedAdBlockSessions', 'function inspectHttpsCertificate'), {
      tabs: new Map(),
      mainWindow: null,
      isPermanentlyBlockedSite: () => false,
      adBlockHostRules: [/(^|\.)doubleclick\.net$/i],
      adBlockPathRules: /a^/
    }, 'this.api = { installAlwaysOnAdBlocker };');
    const targetSession = { webRequest: { onBeforeRequest(_filter, listener) { targetSession.listener = listener; } } };
    context.api.installAlwaysOnAdBlocker(targetSession);
    for (const url of ['https://doubleclick.net./ad', 'https://ads.doubleclick.net./ad']) {
      let cancel = false;
      targetSession.listener({ url, webContentsId: 1 }, result => { cancel = result.cancel; });
      assert.equal(cancel, true, url);
    }
    let cancel = true;
    targetSession.listener({ url: 'https://example.test/', webContentsId: 1 }, result => { cancel = result.cancel; });
    assert.equal(cancel, false);
  });
});
