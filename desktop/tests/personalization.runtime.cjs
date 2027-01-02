const { app, BrowserWindow, WebContentsView, webContents, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const phase = process.argv[2] || 'phase1';
const userData = process.env.NEOFIND_TEST_USERDATA;
const downloads = process.env.NEOFIND_TEST_DOWNLOADS;
const baseUrl = process.env.NEOFIND_TEST_BASE_URL;
if (!userData || !downloads || !baseUrl) throw new Error('Runtime test environment is incomplete.');

app.setPath('userData', userData);
app.setPath('downloads', downloads);
process.env.NEOFIND_RUNTIME_TEST = '1';
require('../main.js');

const UI_URL = pathToFileURL(path.join(__dirname, '..', 'ui.html')).href;
const NEW_TAB_URL = pathToFileURL(path.join(__dirname, '..', 'newtab.html')).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let quitWasDelayed = false;
const verification = { marker: 'not-run', fileMarker: 'not-run', regularFileMarker: null, cookieFound: true, error: null };

function pages() {
  return webContents.getAllWebContents().filter(contents => !contents.isDestroyed());
}
function findPage(url, excludedIds = new Set()) {
  return pages()
    .filter(contents => !excludedIds.has(contents.id) && contents.getURL().startsWith(url))
    .sort((a, b) => b.id - a.id)[0] || null;
}
async function waitFor(predicate, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch (error) { lastError = error; }
    await sleep(100);
  }
  throw new Error(`Timed out: ${label}${lastError ? ` (${lastError.message || lastError})` : ''}`);
}
async function evaluate(contents, source) {
  return contents.executeJavaScript(source);
}
async function waitUi() {
  const window = await waitFor(() => BrowserWindow.getAllWindows().find(item => item.webContents.getURL() === UI_URL), 'main UI window');
  await waitFor(() => evaluate(window.webContents,
    'document.readyState === "complete" && typeof window.neoBrowser === "object" && !document.getElementById("disableHistorySaving").disabled'),
  'renderer preference initialization');
  return window;
}
async function waitNewTab() {
  const page = await waitFor(() => findPage(NEW_TAB_URL), 'internal New Tab page');
  await waitFor(() => evaluate(page,
    'typeof window.neoNewTab === "object" && document.querySelectorAll(".search-engine-option").length > 0'),
  'New Tab preference initialization');
  return page;
}
async function openTab(ui, url, options = {}) {
  const excludedIds = new Set(pages().map(contents => contents.id));
  const id = await evaluate(ui.webContents,
    `window.neoBrowser.createTab(${JSON.stringify(url)}, ${JSON.stringify(options)})`);
  const target = url === 'about:newtab' ? NEW_TAB_URL : url;
  const page = await waitFor(() => findPage(target, excludedIds), `new tab ${url}`);
  return { id, page };
}
async function setUiPreferences(ui, patch) {
  return evaluate(ui.webContents, `(async () => {
    const state = await window.neoBrowser.setPreferences(${JSON.stringify(patch)});
    applyPersonalizationState(state);
    return state;
  })()`);
}
async function activeUrl(ui) {
  return evaluate(ui.webContents, `(() => {
    const state = lastTabsState;
    const tab = state && state.tabs.find(item => item.id === state.activeTabId);
    return tab ? tab.url : '';
  })()`);
}

app.on('quit', () => {
  if (phase !== 'phase1') return;
  try {
    assert.equal(quitWasDelayed, true, 'quit must wait for private cleanup');
    assert.equal(verification.error, null, verification.error || 'private verification failed');
    assert.equal(verification.marker, null, 'private HTTP localStorage must be cleared');
    assert.equal(verification.fileMarker, null, 'private file:// localStorage must be cleared');
    assert.equal(verification.regularFileMarker, 'keep', 'regular app-owned file:// data must survive private clearing');
    assert.equal(verification.cookieFound, false, 'private cookies must be cleared');
    console.log('PHASE1_OK');
  } catch (error) {
    console.error(`PHASE1_VERIFICATION_FAILED ${error.stack || error}`);
    process.exitCode = 1;
  }
});

async function runPhase1() {
  console.log('PHASE1_START');
  const ui = await waitUi();
  const initial = await evaluate(ui.webContents, 'window.neoBrowser.getPreferences()');
  assert.equal(initial.historySavingDisabled, true, 'history must fail closed before legacy migration');
  assert.equal(fs.existsSync(path.join(userData, 'browser-session.json')), false, 'opt-out must delete the seeded session');
  assert.notEqual(await activeUrl(ui), 'https://example.invalid/?token=runtime-secret', 'opt-out must not restore the seeded URL');
  const { page: initialNewTab } = await openTab(ui, 'about:newtab');

  await evaluate(initialNewTab, 'localStorage.setItem("neofind.runtimeProbe", "from-newtab")');
  const sharedFileOrigin = await evaluate(ui.webContents, 'localStorage.getItem("neofind.runtimeProbe")');
  console.log(`FILE_ORIGIN_SHARED=${JSON.stringify(sharedFileOrigin)}`);

  // Website data must be cleared without touching file:// preferences or downloads.
  await evaluate(ui.webContents, 'localStorage.setItem("neofind.runtimeMarker", "keep")');
  const sentinel = path.join(downloads, 'sentinel.txt');
  assert.equal(fs.existsSync(sentinel), true);
  const clearUrl = `${baseUrl}/clear`;
  const { page: clearPage } = await openTab(ui, clearUrl);
  await evaluate(clearPage, 'localStorage.setItem("runtimeMarker", "clear"); document.cookie = "runtimeCookie=clear; path=/"; true');
  const clearResult = await evaluate(ui.webContents, 'window.neoBrowser.clearBrowserData()');
  assert.equal(clearResult.ok, true, clearResult.message || 'clearBrowserData failed');
  assert.equal(await evaluate(ui.webContents, 'localStorage.getItem("neofind.runtimeMarker")'), 'keep');
  assert.equal(await evaluate(initialNewTab, 'localStorage.getItem("neofind.runtimeProbe")'), 'from-newtab');
  assert.equal(await evaluate(clearPage, 'localStorage.getItem("runtimeMarker")'), null);
  const clearCookies = await clearPage.session.cookies.get({ url: `${baseUrl}/` });
  assert.equal(clearCookies.some(cookie => cookie.name === 'runtimeCookie'), false);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'downloaded files must survive');
  console.log('PHASE1_CLEAR_OK');

  // Arbitrary local files are fail-closed in the address bar and never execute.
  const arbitraryPath = path.join(userData, 'arbitrary-local.html');
  fs.writeFileSync(arbitraryPath, '<!doctype html><title>ARBITRARY_FILE_EXECUTED</title><body>arbitrary-local-secret</body>');
  const arbitraryUrl = pathToFileURL(arbitraryPath).href;
  const { page: filePage } = await openTab(ui, `${baseUrl}/file-test`);
  await evaluate(ui.webContents, `window.neoBrowser.navigate(${JSON.stringify(arbitraryUrl)}); true`);
  await waitFor(() => filePage.getURL().startsWith('data:text/html'), 'arbitrary file disabled page');
  assert.equal(await evaluate(filePage, 'document.title'), 'Local files disabled');
  assert.equal(await evaluate(filePage, 'document.body.innerText.includes("Local files are temporarily disabled")'), true);
  assert.equal(await evaluate(filePage, 'document.body.innerText.includes("arbitrary-local-secret")'), false);
  assert.equal(filePage.getURL().includes('arbitrary-local'), false);
  console.log('PHASE1_FILE_BLOCK_OK');

  // The same provider must drive New Tab and address-bar classification. External
  // Bing requests are cancelled; only the resulting target URL is inspected.
  const { page: providerPage } = await openTab(ui, 'about:newtab');
  const providerState = await evaluate(providerPage, 'window.neoNewTab.setPreferences({searchProvider:"bing"})');
  assert.equal(providerState.searchProvider, 'bing');
  const expectedSearch = 'https://www.bing.com/search?q=runtime%20query';
  assert.equal(await evaluate(providerPage, 'window.neoNewTab.buildSearchUrl("runtime query")'), expectedSearch);
  assert.equal(await evaluate(ui.webContents, 'window.neoBrowser.buildSearchUrl("runtime query")'), expectedSearch);
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://www.bing.com/*'] }, (_details, callback) => {
    callback({ cancel: true });
  });
  await evaluate(ui.webContents, 'window.neoBrowser.navigate("runtime query"); true');
  await waitFor(async () => await activeUrl(ui) === expectedSearch, 'address-bar provider navigation');
  await waitFor(() => providerPage.getURL().startsWith('data:text/html'), 'cancelled navigation error page');
  assert.equal(await evaluate(providerPage, 'typeof window.neoNewTab'), 'undefined', 'remote documents must not inherit the New Tab bridge');
  console.log('PHASE1_PROVIDER_OK');

  // Opt-out must clear and hide recent sites on both read and write.
  await setUiPreferences(ui, { historySavingDisabled: false });
  await evaluate(ui.webContents, 'window.neoBrowser.clearRecentSites()');
  const regularUrl = `${baseUrl}/regular`;
  assert.equal(await evaluate(ui.webContents, `window.neoBrowser.recordRecentSite({url:${JSON.stringify(regularUrl)}, title:"Regular"})`), true);
  let preferences = await evaluate(ui.webContents, 'window.neoBrowser.getPreferences()');
  assert.equal(preferences.recentSites.some(row => row.url === regularUrl), true);
  await setUiPreferences(ui, { historySavingDisabled: true });
  preferences = await evaluate(ui.webContents, 'window.neoBrowser.getPreferences()');
  assert.equal(preferences.historySavingDisabled, true);
  assert.deepEqual(preferences.recentSites, []);
  const recentPath = path.join(userData, 'recent-sites.json');
  assert.equal(fs.existsSync(recentPath), false);
  assert.equal(await evaluate(ui.webContents, `window.neoBrowser.recordRecentSite({url:${JSON.stringify(baseUrl + '/disabled')}, title:"Disabled"})`), false);
  fs.writeFileSync(recentPath, JSON.stringify([{ url: `${baseUrl}/hidden`, title: 'Hidden', visitedAt: 1 }]));
  assert.deepEqual(await evaluate(ui.webContents, 'window.neoBrowser.getRecentSites()'), []);
  assert.deepEqual((await evaluate(initialNewTab, 'window.neoNewTab.getPreferences()')).recentSites, []);
  fs.rmSync(recentPath, { force: true });
  console.log('PHASE1_OPT_OUT_OK');

  // Incognito must not write recent sites, and quit must wait for its cleanup.
  await setUiPreferences(ui, { historySavingDisabled: false });
  await evaluate(ui.webContents, 'window.neoBrowser.clearRecentSites()');
  const privateUrl = `${baseUrl}/private`;
  const { id: privateId, page: privatePage } = await openTab(ui, 'about:newtab', { private: true });
  await evaluate(privatePage, 'localStorage.setItem("privateFileMarker", "clear"); true');
  await evaluate(ui.webContents, `window.neoBrowser.navigate(${JSON.stringify(privateUrl)}); true`);
  await waitFor(() => privatePage.getURL() === privateUrl, 'private HTTP navigation in the same partition');
  await evaluate(privatePage, 'localStorage.setItem("privateMarker", "clear"); document.cookie = "privateCookie=clear; path=/"; true');
  await sleep(500);
  const privateRecent = await evaluate(ui.webContents, 'window.neoBrowser.getRecentSites()');
  assert.equal(privateRecent.some(row => row.url === privateUrl), false);

  const persistedUrl = `${baseUrl}/persisted`;
  assert.equal(await evaluate(ui.webContents, `window.neoBrowser.recordRecentSite({url:${JSON.stringify(persistedUrl)}, title:"Persisted"})`), true);

  // Seed legacy values only after all New Tab pages have been created, so a new
  // page cannot overwrite them with current defaults before the second launch.
  const legacyNewTab = await waitNewTab();
  await evaluate(legacyNewTab, 'localStorage.setItem("neoBrowserSearchEngine", "duckduckgo"); localStorage.setItem("neofind.newTabBackground", "mountains"); true');
  await evaluate(ui.webContents, 'localStorage.setItem("neofind.disableHistorySaving", "false"); localStorage.setItem("neofind.browserLanguage", "fr"); localStorage.setItem("neofind.runtimeMarker", "keep"); true');

  const privateSession = privatePage.session;
  const originalClearData = privateSession.clearData.bind(privateSession);
  let clearStarted = false;
  let notifyStarted;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  let releaseClear;
  const clearGate = new Promise(resolve => { releaseClear = resolve; });
  privateSession.clearData = async options => {
    clearStarted = true;
    notifyStarted();
    await clearGate;
    const result = await originalClearData(options);
    const verifyView = new WebContentsView({
      webPreferences: {
        partition: `neofind-private-${privateId}`,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    });
    try {
      await verifyView.webContents.loadURL(privateUrl);
      verification.marker = await evaluate(verifyView.webContents, 'localStorage.getItem("privateMarker")');
      const cookies = await privateSession.cookies.get({ url: privateUrl });
      verification.cookieFound = cookies.some(cookie => cookie.name === 'privateCookie');
      await verifyView.webContents.loadURL(NEW_TAB_URL);
      verification.fileMarker = await evaluate(verifyView.webContents, 'localStorage.getItem("privateFileMarker")');
      verification.regularFileMarker = await evaluate(ui.webContents, 'localStorage.getItem("neofind.runtimeMarker")');
    } catch (error) {
      verification.error = String(error && error.stack || error);
    } finally {
      verifyView.webContents.close();
    }
    return result;
  };

  await evaluate(ui.webContents, `window.neoBrowser.closeTab(${privateId}); true`);
  await waitFor(() => clearStarted, 'private clearData start');
  await started;
  try {
    app.quit();
    await sleep(350);
    assert.equal(ui.isDestroyed(), false, 'window must remain open while private cleanup is pending');
    quitWasDelayed = true;
  } finally {
    releaseClear();
  }
  await waitFor(() => BrowserWindow.getAllWindows().length === 0, 'quit after private cleanup', 25000);
}

async function runPhase2() {
  console.log('PHASE2_START');
  const ui = await waitUi();
  const preferences = await evaluate(ui.webContents, 'window.neoBrowser.getPreferences()');
  const { page: newTab } = await openTab(ui, 'about:newtab');
  assert.equal(preferences.searchProvider, 'duckduckgo', 'legacy provider must migrate');
  assert.equal(preferences.newTabBackground, 'mountains', 'legacy background must migrate');
  assert.equal(preferences.historySavingDisabled, false, 'legacy privacy choice must migrate');
  assert.equal(preferences.language, 'fr', 'legacy language must migrate and update runtime language');
  assert.equal(preferences.recentSites.some(row => row.url === `${baseUrl}/persisted`), true, 'recent sites must survive restart after migration');

  const newTabState = await evaluate(newTab, `({
    language: document.documentElement.lang,
    background: document.body.dataset.newtabBackground,
    provider: document.getElementById("newtabSearchEngineButton").title
  })`);
  assert.equal(newTabState.language, 'fr');
  assert.equal(newTabState.background, 'mountains');
  assert.match(newTabState.provider, /DuckDuckGo/);
  assert.equal(await evaluate(ui.webContents, 'localStorage.getItem("neofind.runtimeMarker")'), 'keep');
  assert.equal(fs.readFileSync(path.join(downloads, 'sentinel.txt'), 'utf8'), 'downloaded files must survive');

  await setUiPreferences(ui, { historySavingDisabled: true });
  const optedOut = await evaluate(ui.webContents, 'window.neoBrowser.getPreferences()');
  assert.deepEqual(optedOut.recentSites, []);
  assert.equal(fs.existsSync(path.join(userData, 'recent-sites.json')), false);
  assert.equal(await evaluate(ui.webContents, `window.neoBrowser.recordRecentSite({url:${JSON.stringify(baseUrl + '/after-restart')}, title:"Blocked"})`), false);
  console.log('PHASE2_OK');
  app.quit();
}

app.whenReady().then(async () => {
  try {
    if (phase === 'phase1') await runPhase1();
    else if (phase === 'phase2') await runPhase2();
    else throw new Error(`Unknown runtime phase: ${phase}`);
  } catch (error) {
    console.error(`RUNTIME_ERROR ${error && error.stack || error}`);
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        console.error(await evaluate(window.webContents, 'document.getElementById("privacyStatus")?.textContent || document.getElementById("newtabStatus")?.textContent || ""'));
      } catch {}
    }
    process.exitCode = 1;
    app.exit(1);
  }
});
