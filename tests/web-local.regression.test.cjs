const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const index = read('index.html');
const manifest = JSON.parse(read('manifest.json'));
const serviceWorker = read('sw.js');
const opensearch = read('opensearch.xml');
const firebaseManifest = JSON.parse(read('vendor/firebase/hashes.json'));

function ok(value, message) {
  assert.ok(value, message);
}

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  ok(start !== -1, `Missing section start: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  ok(end !== -1, `Missing section end: ${endMarker}`);
  return source.slice(start, end);
}

function withoutScriptsAndStyles(source) {
  return source.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}

function arrayValuesFrom(source, name) {
  const match = source.match(new RegExp(`\\b${name}\\s*=\\s*\\[([\\s\\S]*?)\\]`));
  ok(match, `Missing array ${name}`);
  return [...match[1].matchAll(/["']([^"']+)["']/g)].map(item => item[1]);
}

function arrayValues(name) {
  return arrayValuesFrom(index, name);
}

function escapeSource() {
  return section(index, 'function escapeHtml(str) {', '// karty wyników');
}

function urlSource() {
  return section(index, 'function neoSafeExternalUrl', 'async function getAIResponse');
}

function makeContext(globals = {}, includeUrls = true) {
  const context = vm.createContext({ URL, ...globals });
  vm.runInContext(escapeSource(), context);
  if (includeUrls) vm.runInContext(urlSource(), context);
  return context;
}

function fakeElement() {
  return {
    children: [],
    parentNode: null,
    innerHTML: '',
    className: '',
    scrollTop: 0,
    scrollHeight: 0,
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      const index = this.parentNode.children.indexOf(this);
      if (index !== -1) this.parentNode.children.splice(index, 1);
      this.parentNode = null;
    }
  };
}

function collectedHtml(element) {
  return [element.innerHTML, ...element.children.map(collectedHtml)].join('\n');
}

function assertNoDangerousUrls(html, label) {
  ok(!/(?:href|src)\s*=\s*["']\s*(?:javascript|data):/i.test(html), `${label}: dangerous URL attribute`);
  ok(!html.includes('javascript:'), `${label}: javascript URL leaked`);
  ok(!html.includes('data:'), `${label}: data URL leaked`);
}

function pngSize(file) {
  const bytes = fs.readFileSync(path.join(root, file));
  ok(bytes.length >= 24 && bytes.toString('ascii', 1, 4) === 'PNG', `${file}: invalid PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function createSwHarness(scope, networkTimeoutMs) {
  const listeners = {};
  const entries = new Map();
  const keyFor = request => typeof request === 'string'
    ? new URL(request, scope).href
    : new URL(request.url, scope).href;
  const makeResponse = body => ({
    ok: true,
    body,
    clone() { return makeResponse(body); }
  });
  const match = (request, options = {}) => {
    const key = keyFor(request);
    if (entries.has(key)) return entries.get(key);
    if (options.ignoreSearch) {
      const wanted = new URL(key);
      for (const [candidate, response] of entries) {
        const current = new URL(candidate);
        if (current.origin === wanted.origin && current.pathname === wanted.pathname) return response;
      }
    }
    return undefined;
  };
  const cache = {
    async addAll(urls) {
      for (const url of urls) entries.set(keyFor(url), makeResponse(`cached:${keyFor(url)}`));
    },
    async put(request, response) {
      entries.set(keyFor(request), response);
    },
    async match(request, options) {
      return match(request, options);
    }
  };
  const caches = {
    async open() { return cache; },
    async match(request, options) { return match(request, options); },
    async keys() { return ['neofind-v20']; },
    async delete() { return true; }
  };
  const self = {
    registration: { scope },
    location: new URL(scope),
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener(type, handler) { listeners[type] = handler; }
  };
  let fetchImpl = async () => { throw new Error('offline'); };
  const context = vm.createContext({
    self,
    caches,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    fetch: (...args) => fetchImpl(...args)
  });
  let source = serviceWorker;
  if (networkTimeoutMs !== undefined) {
    source = source.replace(/const NETWORK_TIMEOUT_MS = \d+;/, `const NETWORK_TIMEOUT_MS = ${networkTimeoutMs};`);
    ok(source.includes(`const NETWORK_TIMEOUT_MS = ${networkTimeoutMs};`), 'SW network timeout constant is missing');
  }
  vm.runInContext(source, context);
  return {
    listeners,
    entries,
    keyFor,
    makeResponse,
    setFetch(implementation) { fetchImpl = implementation; }
  };
}

async function installSw(harness) {
  let pending;
  harness.listeners.install({ waitUntil(promise) { pending = promise; } });
  ok(pending, 'SW install did not call waitUntil');
  await pending;
}

async function fetchSw(harness, url, mode = 'same-origin') {
  let pending;
  harness.listeners.fetch({
    request: { method: 'GET', url, mode },
    respondWith(promise) { pending = promise; }
  });
  ok(pending, `SW did not handle ${url}`);
  return pending;
}

describe('web local regressions', () => {
  it('keeps the account block and aligns every administrator list with Firestore', () => {
    const blocked = arrayValues('BLOCKED_EMAILS').map(value => value.trim().toLowerCase());
    ok(blocked.length > 0, 'BLOCKED_EMAILS must remain populated');
    ok(index.includes('BLOCKED_EMAILS.includes(user.email)'), 'account block check must remain');
    for (const name of [
      'ADMIN_EMAILS',
      'NEO_UPDATE_ADMINS',
      'OWNER_EMAILS',
      'PREMIUM_EMAILS',
      'DEVELOPER_BADGE_EMAILS',
      'DEVELOPER_EMAILS'
    ]) {
      const values = arrayValues(name).map(value => value.trim().toLowerCase());
      ok(values.every(value => !blocked.includes(value)), `${name} still contains a blocked address`);
    }

    ok(index.includes('const adminEmails = ADMIN_EMAILS;'), 'Support must reuse the shared administrator list');
    const rules = read('firestore.rules');
    const adminBlock = rules.match(/function hasAdminEmail\(\) \{([\s\S]*?)\n    \}/);
    ok(adminBlock, 'Firestore hasAdminEmail block is missing');
    const ruleAdmins = [...adminBlock[1].matchAll(/"([^"]+@[^"]+)"/g)]
      .map(match => match[1].trim().toLowerCase());
    const expected = [...new Set(ruleAdmins)].sort().join('|');
    const social = read('neo-social.js');
    for (const [label, values] of [
      ['index ADMIN_EMAILS', arrayValues('ADMIN_EMAILS')],
      ['index NEO_UPDATE_ADMINS', arrayValues('NEO_UPDATE_ADMINS')],
      ['NeoSocial ADMIN_EMAILS', arrayValuesFrom(social, 'ADMIN_EMAILS')]
    ]) {
      const actual = [...new Set(values.map(value => value.trim().toLowerCase()))].sort().join('|');
      ok(actual === expected, `${label} does not match the Firestore administrator contract`);
      ok(values.every(value => !blocked.includes(value.trim().toLowerCase())), `${label} contains a blocked address`);
    }
  });

  it('has no static duplicate IDs after ignoring scripts and styles', () => {
    const html = withoutScriptsAndStyles(index);
    const ids = new Map();
    for (const match of html.matchAll(/\bid\s*=\s*(["'])([\s\S]*?)\1/gi)) {
      ids.set(match[2], (ids.get(match[2]) || 0) + 1);
    }
    const duplicates = [...ids].filter(([, count]) => count > 1).map(([id]) => id);
    ok(duplicates.length === 0, `duplicate static IDs: ${duplicates.join(', ')}`);

    const privacy = section(html, '<div id="privacyBox"', '<div id="newsBox"');
    ok(privacy.includes('id="privacyCloseBtn"'), 'privacy close button needs its own ID');
    ok(privacy.includes('onclick="closePrivacy()"'), 'privacy close button must call closePrivacy');
    ok(!privacy.includes('id="reportCloseBtn"'), 'privacy must not reuse reportCloseBtn');
    ok(index.includes('upd("privacyCloseBtn", t.close)'), 'privacy close button needs translation');

    const full = section(index, '<div id="neoAiFullPage">', '<!-- START -->');
    for (const id of ['neoAiFullMessages', 'neoAiFullGreetTxt', 'neoAiFullInputArea', 'neoAiFullInput', 'neoAiFullSend']) {
      ok(full.includes(`id="${id}"`), `missing fullscreen ID ${id}`);
    }
    ok(full.includes('window.sendNeoAiFullPageMessage = async function()'), 'fullscreen needs its own handler');
    ok(!/window\.sendNeoAiMessage\s*=/.test(full), 'fullscreen overwrites the windowed handler');
    ok(full.includes('sendNeoAiFullPageMessage()'), 'fullscreen inline handlers are not connected');
    ok(index.includes('window.sendNeoAiMessage=async function(){'), 'windowed handler must remain');
    ok(index.includes('#neoAiFullMessages .chat-msg-them'), 'fullscreen message CSS is missing');
    ok(index.includes('#neoAiFullInput:disabled'), 'fullscreen disabled CSS is missing');
    ok(index.includes('#neoAiFullSend:hover'), 'fullscreen hover CSS is missing');
  });

  it('matches game names behaviorally with real word boundaries and whitespace', () => {
    const context = vm.createContext({});
    vm.runInContext(section(index, 'function neoGameMentioned', 'async function neoWiki'), context);
    for (const question of [
      'I play Minecraft',
      'I play ROBLOX',
      'Grow   a Garden',
      'Blox Fruits',
      'Adopt Me',
      'RIVALS'
    ]) {
      ok(context.neoGameMentioned(question), `should match: ${question}`);
    }
    for (const question of ['Minecrafty', 'notminecraft', 'hello', '']) {
      ok(!context.neoGameMentioned(question), `should not match: ${question}`);
    }
  });

  it('accepts only absolute HTTP(S) URLs in the shared validator', () => {
    const context = makeContext();
    for (const value of ['https://example.com/a?x=1&y=2', 'http://localhost:8080/x']) {
      ok(/^https?:\/\//.test(context.neoSafeExternalUrl(value)), `should accept ${value}`);
    }
    for (const value of [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg/>',
      'vbscript:msgbox(1)',
      'file:///tmp/a',
      '/relative',
      '//example.com/a',
      'not a URL',
      ''
    ]) {
      ok(context.neoSafeExternalUrl(value) === '', `should reject ${value}`);
    }
  });

  it('filters dangerous wiki, card, and shopping URLs behaviorally', async () => {
    const context = makeContext();
    const sources = context.neoSourcesHtml({ sources: [
      { title: 'bad-js', url: 'javascript:alert(1)' },
      { title: 'bad-data', url: 'data:text/html,bad' },
      { title: 'good', url: 'https://example.com/ok?x=1&y=2' }
    ] });
    ok(sources.includes('https://example.com/ok'), 'valid wiki source was lost');
    assertNoDangerousUrls(sources, 'neoSourcesHtml');

    const results = { innerHTML: '' };
    const cardContext = makeContext({ document: { getElementById: () => results } });
    vm.runInContext(section(index, 'function renderCards(items) {', '/* =========================\n   FRIENDS SYSTEM'), cardContext);
    cardContext.renderCards([
      { title: 'bad-js', link: 'javascript:alert(1)' },
      { title: 'bad-data', link: 'data:text/html,bad' },
      { title: 'good', link: 'https://example.com/card' }
    ]);
    ok(results.innerHTML.includes('https://example.com/card'), 'valid card was lost');
    assertNoDangerousUrls(results.innerHTML, 'renderCards');

    const box = fakeElement();
    const shoppingContext = makeContext({
      document: {
        getElementById: id => id === 'neoAiMessages' ? box : null,
        createElement: () => fakeElement()
      },
      fetch: async () => ({ json: async () => [
        { name: 'bad-js', url: 'javascript:alert(1)', domain: 'javascript:alert(1)' },
        { name: 'bad-data', url: 'data:text/html,bad' },
        { name: 'good', url: 'https://example.com/offer' }
      ] })
    });
    vm.runInContext(section(index, 'async function renderNeoAiShopping(query){', '\ninitNeoAiModelSelector();'), shoppingContext);
    await shoppingContext.renderNeoAiShopping('test');
    const shoppingHtml = collectedHtml(box);
    ok(shoppingHtml.includes('https://example.com/offer'), 'valid shopping offer was lost');
    assertNoDangerousUrls(shoppingHtml, 'renderNeoAiShopping');
  });

  it('escapes lock-screen user data and encodes the complete mailto body', () => {
    const document = { documentElement: { innerHTML: '' }, body: {} };
    const context = makeContext({
      document,
      window: { stop() {} },
      setTimeout() {}
    }, false);
    vm.runInContext(section(index, 'function triggerCustomLockScreen', 'const BANNED_KEYWORDS'), context);
    const email = 'user@example.com"><img src=x onerror=alert(1)>';
    const reason = 'reason </div><svg onload=alert(1)> & "quoted"';
    assert.throws(() => context.triggerCustomLockScreen(email, reason), /Application terminated/);
    const html = document.documentElement.innerHTML;
    ok(!html.includes(email), 'raw userEmail reached innerHTML');
    ok(!html.includes(reason), 'raw blockReason reached innerHTML');
    ok(html.includes('&lt;img'), 'userEmail was not HTML escaped');
    ok(html.includes('&lt;svg'), 'blockReason was not HTML escaped');
    const link = html.match(/<a href="([^"]*)" class="support-btn"/);
    ok(link, 'support mailto link is missing');
    ok(link[1].startsWith('mailto:'), 'support link must remain mailto');
    ok(!link[1].includes('<') && !link[1].includes('"'), 'mailto attribute is not escaped');
    ok(link[1].includes('%3C'), 'mailto body was not URL encoded');
  });

  it('escapes parental time values without changing the time-lock decision', () => {
    const document = {
      documentElement: { innerHTML: '' },
      body: {},
      getElementById: () => null
    };
    const start = '22:00</b><img src=x onerror=alert(1)>';
    const end = '07:00<svg onload=alert(1)>';
    const context = makeContext({
      document,
      currentUserPCData: { timeStart: start, timeEnd: end },
      isTimeLocked: () => true,
      neofindTranslatePage() {},
      window: { stop() {} }
    }, false);
    vm.runInContext(section(index, 'function checkGlobalTimeLock()', '// 5. PIN'), context);
    assert.throws(() => context.checkGlobalTimeLock(), /parental control time range/);
    const html = document.documentElement.innerHTML;
    ok(!html.includes(start) && !html.includes(end), 'raw parental time reached innerHTML');
    ok(html.includes('&lt;img') && html.includes('&lt;svg'), 'parental times were not escaped');
    const panel = section(index, 'function renderParentalControlUI()', '// ========================================================\n// KONFIGURACJA NIESPODZIANKI');
    ok(!panel.includes('${currentUserPCData.timeStart}'), 'parental panel has raw timeStart');
    ok(!panel.includes('${currentUserPCData.timeEnd}'), 'parental panel has raw timeEnd');
  });

  it('uses relative local links and preserves external URLs', () => {
    const credits = read('credits.html');
    const awards = read('awards.html');
    const app = read('app/index.html');
    for (const [file, html] of [
      ['index.html', index],
      ['app/index.html', app],
      ['credits.html', credits],
      ['awards.html', awards]
    ]) {
      ok(!/(?:src|href)=["']\/(?!\/)/.test(html), `${file}: root-absolute local src/href remains`);
    }
    ok(index.includes("location.replace('./credits.html')"), 'credits redirect is not relative');
    ok(index.includes("location.replace('./awards.html')"), 'awards redirect is not relative');
    ok(index.includes('<script src="./holiday.js"></script>'), 'holiday script is not relative');
    ok(index.includes("icon: './icon_round.png'"), 'notification icon is not relative');
    ok(index.includes('https://fonts.googleapis.com'), 'external font URL changed');
    ok(index.includes('https://adyrianwilczek.github.io/NeoFind/logo.png'), 'external logo URL changed');
    ok(credits.includes('href="./icon_nobg.png"'), 'credits icon is not relative');
    ok(awards.includes('href="./app/"'), 'awards back link is not relative');
    ok(app.includes('location.replace("../?" + params + location.hash)'), 'app redirect is not relative');
    ok(app.includes('href="../?app=1"'), 'app fallback link is not relative');

    const template = opensearch.match(/template="([^"]+)"/);
    ok(template, 'OpenSearch template is missing');
    for (const scope of ['https://example.test/', 'https://example.test/NeoFind/']) {
      const base = new URL('opensearch.xml', scope);
      const resolved = new URL(template[1].replace('{searchTerms}', 'test'), base);
      ok(resolved.href === new URL('search?q=test', scope).href, 'OpenSearch does not resolve within scope');
      ok(new URL('./app/', new URL('awards.html', scope)).href === new URL('app/', scope).href, 'awards back link escapes scope');
      ok(new URL('../?app=1', new URL('app/', scope)).href === new URL('?app=1', scope).href, 'app redirect escapes scope');
      ok(new URL('./icon_nobg.png', new URL('credits.html', scope)).href === new URL('icon_nobg.png', scope).href, 'credits icon escapes scope');
      for (const match of credits.matchAll(/href="\.\/"/g)) {
        ok(new URL(match[0].slice(6, -1), new URL('credits.html', scope)).href === scope, 'credits home link escapes scope');
      }
    }
  });

  it('declares real icon sizes and resolves manifest URLs at root and subpath', () => {
    ok(manifest.start_url === './' && manifest.scope === './', 'manifest scope is not relative');
    ok(manifest.icons.length >= 2, 'manifest needs 192 and 512 icons');
    for (const icon of manifest.icons) {
      const size = pngSize(icon.src);
      ok(icon.sizes === `${size.width}x${size.height}`, `${icon.src}: declared size does not match PNG`);
    }
    for (const scope of ['https://example.test/', 'https://example.test/NeoFind/']) {
      ok(new URL(manifest.start_url, scope).href === scope, 'manifest start_url escapes scope');
      for (const icon of manifest.icons) {
        ok(new URL(icon.src, scope).href === `${scope}${icon.src}`, 'icon URL does not resolve inside scope');
        ok(new URL(icon.src, scope).href.startsWith(scope), 'icon URL escapes scope');
      }
    }
  });

  it('vendors the exact Firebase SDK and registers the Service Worker before initialization', () => {
    assert.equal(firebaseManifest.version, '10.7.1');
    assert.equal(firebaseManifest.license, 'Apache-2.0');
    const names = [
      'firebase-app-compat.js',
      'firebase-auth-compat.js',
      'firebase-firestore-compat.js',
      'firebase-storage-compat.js'
    ];
    let previous = -1;
    for (const name of names) {
      const bytes = fs.readFileSync(path.join(root, 'vendor/firebase', name));
      const expected = firebaseManifest.files[name];
      ok(expected, `Missing hash manifest entry for ${name}`);
      assert.equal(bytes.length, expected.bytes, `${name}: byte length changed`);
      assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), expected.sha256, `${name}: hash changed`);
      const src = `./vendor/firebase/${name}`;
      const position = index.indexOf(`<script src="${src}"></script>`);
      ok(position > previous, `${name}: missing local script or incorrect compat order`);
      previous = position;
      for (const scope of ['https://example.test/', 'https://example.test/NeoFind/']) {
        ok(new URL(src, scope).href === `${scope}vendor/firebase/${name}`, `${name}: URL escapes scope`);
      }
    }
    ok(previous < index.indexOf('<script src="database.js"></script>'), 'Firebase compat scripts must load before database.js');
    ok(!index.includes('https://www.gstatic.com/firebasejs/'), 'cached HTML still depends on the Firebase CDN');
    const registration = index.indexOf('navigator.serviceWorker.register("./sw.js"');
    ok(registration !== -1 && registration < index.indexOf('./vendor/firebase/firebase-app-compat.js'), 'SW registration must precede Firebase initialization');
    assert.equal((index.match(/navigator\.serviceWorker\.register/g) || []).length, 1, 'SW must be registered exactly once');
    ok(fs.existsSync(path.join(root, 'vendor/firebase/LICENSE.txt')), 'Firebase license is missing');
    ok(fs.existsSync(path.join(root, 'vendor/firebase/NOTICE.txt')), 'Firebase vendor notice is missing');
  });

  it('loads the vendored compat bundles and initializes one app without network access', () => {
    const context = vm.createContext({
      console: { log() {}, info() {}, warn() {}, error() {} },
      URL,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      navigator: { userAgent: 'NeoFind offline contract test' },
      location: new URL('https://example.test/'),
      fetch() { throw new Error('Network access was not expected'); }
    });
    context.self = context;
    context.window = context;
    for (const name of Object.keys(firebaseManifest.files)) {
      vm.runInContext(read(`vendor/firebase/${name}`), context, { filename: name });
    }
    assert.equal(context.firebase.SDK_VERSION, '10.7.1');
    for (const api of ['initializeApp', 'auth', 'firestore', 'storage']) {
      assert.equal(typeof context.firebase[api], 'function', `Firebase ${api} compat API is missing`);
    }
    const app = context.firebase.initializeApp({
      apiKey: 'offline-test-key',
      projectId: 'demo-neofind-offline',
      appId: 'offline-test-app'
    });
    assert.ok(app);
    assert.equal(context.firebase.apps.length, 1);
    assert.ok(context.firebase.auth(app), 'Auth service could not be created offline');
    assert.ok(context.firebase.firestore(app), 'Firestore service could not be created offline');
    assert.ok(context.firebase.storage(app), 'Storage service could not be created offline');
  });

  it('installs local assets and falls back offline for both registration scopes', async () => {
    const assetList = serviceWorker.match(/const ASSETS = \[([\s\S]*?)\];/);
    ok(assetList, 'SW asset list is missing');
    for (const match of assetList[1].matchAll(/"([^"]+)"/g)) {
      const file = match[1] === './' ? 'index.html' : match[1];
      ok(fs.existsSync(path.join(root, file)), `SW asset does not exist: ${file}`);
    }
    for (const scope of ['https://example.test/', 'https://example.test/NeoFind/']) {
      const harness = createSwHarness(scope);
      await installSw(harness);
      const urls = [...harness.entries.keys()];
      ok(urls.length > 0 && urls.every(url => url.startsWith(scope)), 'SW assets escape registration scope');
      const requiredFiles = [
        'index.html', 'app/index.html', 'database.js', 'neo-social.js', 'holiday.js',
        'icon-192.png', 'icon-512.png',
        'vendor/firebase/firebase-app-compat.js',
        'vendor/firebase/firebase-auth-compat.js',
        'vendor/firebase/firebase-firestore-compat.js',
        'vendor/firebase/firebase-storage-compat.js'
      ];
      for (const file of requiredFiles) {
        ok(urls.includes(new URL(file, scope).href), `SW did not cache ${file} at ${scope}`);
      }

      harness.setFetch(async () => { throw new Error('offline'); });
      for (const file of requiredFiles) {
        const response = await fetchSw(harness, new URL(file, scope).href);
        ok(response.body.includes(file), `SW did not serve ${file} offline at ${scope}`);
      }
      const fallback = await fetchSw(harness, new URL('settings', scope).href, 'navigate');
      ok(fallback.body.includes('/index.html'), 'navigation did not use the cached index fallback');
      const script = await fetchSw(harness, new URL('neo-social.js?v=0.1.83-security', scope).href);
      ok(script.body.includes('neo-social.js'), 'versioned local script was not available offline');

      harness.setFetch(async request => harness.makeResponse(`network:${harness.keyFor(request)}`));
      const online = await fetchSw(harness, new URL('database.js', scope).href);
      ok(online.body.startsWith('network:'), 'SW is not network-first');
      ok(harness.entries.get(new URL('database.js', scope).href).body.startsWith('network:'), 'network response was not cached');
    }
  });

  it('uses cached assets when the network hangs past the bounded timeout', { timeout: 2000 }, async () => {
    const scope = 'https://example.test/';
    const harness = createSwHarness(scope, 20);
    await installSw(harness);
    let requestSignal;
    harness.setFetch((request, options) => {
      requestSignal = options.signal;
      return new Promise(() => {});
    });

    const started = Date.now();
    const response = await fetchSw(harness, new URL('database.js', scope).href);
    ok(response.body.includes('database.js'), 'SW did not use its cache after a hung network request');
    ok(requestSignal && requestSignal.aborted, 'SW did not abort the hung network request');
    ok(Date.now() - started < 1000, 'SW network fallback exceeded its bounded timeout');
  });

  it('preserves the server timestamp in the explicitly enabled chat control', async () => {
    const input = { value: '  Hello friend  ' };
    const serverTimestamp = { sentinel: 'server-time' };
    let written;
    const context = vm.createContext({
      neoFindLegacyIdentityGuard: () => false,
      document: { getElementById: id => id === 'chatInput' ? input : null },
      currentChatFriend: 'friend@example.test',
      containsBadWord: () => false,
      logAction() {},
      clearTimeout() {},
      typingTimeout: null,
      setTyping() {},
      getChatId: () => 'chat1',
      auth: { currentUser: { email: 'alice@example.test' } },
      chatDisplayName: () => 'Alice',
      firebase: { firestore: { FieldValue: { serverTimestamp: () => serverTimestamp } } },
      db: {
        collection(name) {
          if (name === 'users') {
            return { where: () => ({ get: async () => ({ docs: [] }) }) };
          }
          assert.equal(name, 'chats');
          return {
            doc(id) {
              assert.equal(id, 'chat1');
              return {
                collection(messages) {
                  assert.equal(messages, 'messages');
                  return { add: async data => { written = data; } };
                }
              };
            }
          };
        }
      },
      alert(message) { throw new Error(`Unexpected alert: ${message}`); }
    });
    vm.runInContext(section(index, 'async function sendChatMessage(){', 'async function uploadChatImage'), context);
    await context.sendChatMessage();
    assert.equal(written.text, 'Hello friend');
    assert.equal(written.from, 'alice@example.test');
    assert.equal(written.date, serverTimestamp, 'chat date must be FieldValue.serverTimestamp(), not new Date()');
    assert.equal(input.value, '');
  });

  it('fails closed before chat SDK when the legacy guard is absent', async () => {
    let calls = 0;
    const context = vm.createContext({
      db: { collection() { calls += 1; throw new Error('Firestore must not be called'); } }
    });
    vm.runInContext(section(index, 'async function sendChatMessage(){', 'async function uploadChatImage'), context);
    await context.sendChatMessage();
    assert.equal(calls, 0);
  });

  it('disables email changes without prompts, reauthentication or updateEmail', () => {
    const source = section(index, 'window.changeEmailPrompt = function () {', '/* =========================\n   CHANGE PASSWORD');
    ok(!source.includes('updateEmail'), 'active updateEmail path must be removed');
    ok(index.includes('changeEmailButton.disabled = true'), 'email change button must be disabled');
    let prompts = 0;
    let alerts = 0;
    const windowObject = {};
    const context = vm.createContext({
      window: windowObject,
      prompt() { prompts += 1; },
      alert() { alerts += 1; },
      firebase: { auth: { EmailAuthProvider: { credential() { throw new Error('must not reauthenticate'); } } } }
    });
    vm.runInContext(source, context);
    assert.equal(windowObject.changeEmailPrompt(), false);
    assert.equal(prompts, 0);
    assert.equal(alerts, 1);
  });

  it('blocks support before auth listeners without a client-email admin exemption', () => {
    const support = section(index, 'function startSupportPage() {', 'auth.onAuthStateChanged');
    ok(support.includes('neoFindLegacyIdentityGuard'), 'support must install the fail-closed guard');
    ok(!support.includes('!isAdmin'), 'support must not exempt client-email administrators');
  });

  it('shows maintenance and signs out before any app Firestore access', async () => {
    const makeElement = () => ({
      children: [], style: {}, textContent: '',
      replaceChildren() { this.children = []; },
      appendChild(child) { this.children.push(child); },
      append(...children) { this.children.push(...children); }
    });
    const loginScreen = makeElement();
    const app = makeElement();
    let callback;
    let signOuts = 0;
    let dbCalls = 0;
    const context = vm.createContext({
      document: {
        getElementById(id) { return id === 'loginScreen' ? loginScreen : app; },
        createElement() { return makeElement(); }
      },
      auth: {
        onAuthStateChanged(fn) { callback = fn; },
        async signOut() { signOuts += 1; }
      },
      db: { collection() { dbCalls += 1; throw new Error('Firestore must not be reached'); } }
    });
    const source = section(index, 'let neoFindIdentityMaintenanceVisible', '/* =========================\n   BAN SYSTEM');
    vm.runInContext(source, context);
    await callback({ email: 'user@example.test', emailVerified: true });
    assert.equal(signOuts, 1);
    assert.equal(dbCalls, 0);
    assert.equal(app.style.display, 'none');
    assert.equal(loginScreen.children.length, 1);
    assert.equal(loginScreen.children[0].children[0].textContent, 'NeoFind is temporarily unavailable');
  });

  it('keeps suggestion payloads as text and does not execute inline handlers', () => {
    const suggestionSource = section(index, '/* 🔍 SUGGESTIONS */', '/* ⚙️ SETTINGS */');
    ok(!suggestionSource.includes('suggestionsBox.innerHTML = matches.map'), 'suggestions must not build inline onclick HTML');
    const payload = "');window.__xss=1;//";
    const makeElement = () => ({
      children: [],
      handlers: {},
      textContent: '',
      innerHTML: '',
      value: '',
      addEventListener(type, handler) { this.handlers[type] = handler; },
      appendChild(child) { this.children.push(child); return child; },
      replaceChildren() { this.children = []; this.innerHTML = ''; }
    });
    const search = makeElement();
    const suggestions = makeElement();
    search.value = payload;
    const windowObject = {};
    const context = vm.createContext({
      window: windowObject,
      document: {
        getElementById(id) { return id === 'search' ? search : suggestions; },
        createElement() { return makeElement(); }
      },
      data: { en: [{ title: payload, desc: '', link: '' }] },
      currentLang: 'en',
      isSafeResult: () => true
    });
    vm.runInContext(suggestionSource, context);
    search.handlers.input.call(search);
    assert.equal(suggestions.children.length, 1);
    assert.equal(suggestions.children[0].textContent, payload);
    assert.equal(typeof suggestions.children[0].handlers.click, 'function');
    suggestions.children[0].handlers.click();
    assert.equal(windowObject.__xss, undefined);
    assert.equal(search.value, payload);
  });

  it('uses a server timestamp for problem reports accepted by Firestore rules', async () => {
    const input = { value: '  Something is broken  ' };
    const serverTimestamp = { sentinel: 'report-server-time' };
    let written;
    const context = vm.createContext({
      document: { getElementById: id => id === 'reportText' ? input : null },
      auth: { currentUser: { email: 'alice@example.test' } },
      firebase: { firestore: { FieldValue: { serverTimestamp: () => serverTimestamp } } },
      db: {
        collection(name) {
          assert.equal(name, 'reports');
          return { add: data => { written = data; return Promise.resolve(); } };
        }
      },
      window: { showNeoFindPopup() {} },
      unlockNeoAdvancement() {},
      closeReport() {}
    });
    vm.runInContext(section(index, 'function sendReport(){', '// OCENY'), context);
    context.sendReport();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(written.text, 'Something is broken');
    assert.equal(written.user, 'alice@example.test');
    assert.equal(written.date, serverTimestamp, 'report date must be FieldValue.serverTimestamp(), not new Date()');
    assert.equal(input.value, '');
  });
});
