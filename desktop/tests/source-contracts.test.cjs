const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const main = read('main.js');
const renderer = read('renderer.js');
const newtab = read('newtab.html');
const ui = read('ui.html');
const style = read('style.css');
const mods = read('features-017.js');
const preload = read('preload.js');

describe('Browser personalization and privacy source contracts', () => {
  it('uses scoped clearing and enforces recent-site opt-out and clearing in main', () => {
    assert.match(main, /clearWebsiteData\(session\.defaultSession\)/);
    assert.doesNotMatch(main, /defaultSession\.clearStorageData\s*\(/);
    assert.match(main, /historySavingDisabled/);
    assert.match(main, /clearRecentSites/);
    assert.match(renderer, /clearRecentSites/);
  });

  it('installs a dedicated newtab preload and validates its IPC sender', () => {
    assert.equal(fs.existsSync(path.join(root, 'newtab-preload.js')), true);
    assert.match(main, /newtab-preload\.js/);
    assert.match(main, /function isNewTabSender\s*\(/);
    assert.match(main, /preferences:get/);
    assert.match(newtab, /neoNewTab/);
    assert.doesNotMatch(newtab, /neofind\.browserHistory/);
  });

  it('routes address-bar searches through the shared provider catalog', () => {
    assert.match(main, /buildSearchUrl\(/);
    assert.doesNotMatch(renderer, /function addressOrSearchTarget/);
    assert.doesNotMatch(renderer, /google\.com\/search/);
    assert.match(preload, /getPreferences/);
    assert.match(preload, /setPreferences/);
  });

  it('does not disclose browsing activity through remote favicons', () => {
    assert.doesNotMatch(newtab, /google\.com\/s2\/favicons/);
    assert.doesNotMatch(renderer, /google\.com\/s2\/favicons/);
    assert.doesNotMatch(renderer, /new URL\(["']\/favicon\.ico["']/);
    assert.match(renderer, /side-app-letter/);
  });

  it('supports French consistently and localizes the new tab', () => {
    assert.match(main, /fr:\s*["']fr-FR["']/);
    assert.match(main, /\["en", "pl", "es", "fr"\]/);
    assert.match(ui, /option value="fr"/);
    assert.match(newtab, /fr:\s*\{/);
  });

  it('adds keyboard tab semantics, focus handling and comprehensive reduced motion', () => {
    assert.match(renderer, /role", "tab"/);
    assert.match(renderer, /tabIndex = 0/);
    assert.match(renderer, /ArrowLeft/);
    assert.match(renderer, /ArrowRight/);
    assert.match(renderer, /trapModalFocus/);
    assert.match(style, /\.tab:focus-within \.tab-close/);
    assert.match(style, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    assert.match(style, /neo-rainbow/);
  });

  it('does not offer manual mission completion or broken mission XP events', () => {
    assert.doesNotMatch(renderer, /Mark complete/);
    assert.doesNotMatch(renderer, /awardBrowserXp\(["']gta6_mission_/);
    assert.match(renderer, /completeGtaMission/);
  });

  it('migrates duplicate bookmark stores into the core toolbar', () => {
    assert.match(renderer, /migrateBookmarkStores/);
    assert.match(renderer, /neofind\.importedBookmarks/);
    assert.match(renderer, /neofind\.bookmarks/);
    assert.doesNotMatch(mods, /id:"bookmarks"/);
    assert.doesNotMatch(mods, /id:"french"/);
    assert.doesNotMatch(mods, /Object\.keys\(localStorage\)/);
  });

  it('awaits private-session cleanup and delays window close or quit', () => {
    assert.match(main, /await clearWebsiteData\(privateSession\)/);
    assert.match(main, /pendingPrivateCleanups/);
    assert.match(main, /app\.on\("before-quit", \(event\)/);
    assert.match(main, /event\.preventDefault\(\)/);
    assert.doesNotMatch(main, /tab\.view\.webContents\.session\.clearStorageData/);
  });

  it('expires new-tab privileges on navigation and validates the main frame', () => {
    assert.match(main, /tab\.customNewTab && targetUrl === "about:newtab"/);
    assert.match(main, /event\.senderFrame !== event\.sender\.mainFrame/);
    assert.match(main, /tab\.customNewTab && !isNewTabPageUrl\(navigationUrl\)/);
    assert.doesNotMatch(main, /ulululu\.neofind\.local/);
  });

  it('uses fill-only migration and protects newer preference schemas', () => {
    const store = read('lib/personalization-store.js');
    assert.match(main, /personalizationStore\.migrate/);
    assert.match(store, /current\[key\] === null/);
    assert.match(store, /newer personalization schema is read-only/);
  });

  it('prepares consistent desktop icons without overwriting local work', () => {
    const pkg = JSON.parse(read('package.json'));
    for (const script of ['prestart', 'prebuild:win', 'prerelease:win']) {
      assert.equal(pkg.scripts[script], 'npm run prepare:icons');
    }
    assert.equal(pkg.scripts['prepare:icons'], 'node prepare-icons.cjs');
    assert.equal(pkg.build.win.icon, 'icon.ico');
    assert.ok(pkg.build.files.includes('icon.ico'));
    assert.ok(pkg.build.files.includes('icon_round.png'));
    assert.match(main, /path\.join\(__dirname, "icon_round\.png"\)/);
    assert.match(main, /path\.join\(__dirname, "icon\.ico"\)/);
    assert.match(ui, /src="icon_round\.png"/);
    assert.match(newtab, /src="icon_round\.png"/);

    const targets = ['icon_round.png', 'icon.ico'].map(file => path.join(root, file));
    const before = targets.map(file => fs.readFileSync(file));
    execFileSync(process.execPath, ['prepare-icons.cjs'], { cwd: root, stdio: 'pipe' });
    targets.forEach((file, index) => assert.ok(fs.readFileSync(file).equals(before[index]), file + ' was modified'));
    const rootIcon = fs.readFileSync(path.join(root, '..', 'icon_round.png'));
    assert.ok(fs.readFileSync(path.join(root, 'icon_round.png')).equals(rootIcon));
    const ico = fs.readFileSync(path.join(root, 'icon.ico'));
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    assert.ok(ico.readUInt16LE(4) > 0, 'ICO must contain at least one image');

    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'neofind-icons-'));
    try {
      const desktop = path.join(temporary, 'desktop');
      fs.mkdirSync(desktop);
      const script = path.join(desktop, 'prepare-icons.cjs');
      fs.copyFileSync(path.join(root, 'prepare-icons.cjs'), script);
      fs.copyFileSync(path.join(root, '..', 'icon_round.png'), path.join(temporary, 'icon_round.png'));
      const options = {
        cwd: desktop,
        env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') },
        stdio: 'pipe'
      };
      execFileSync(process.execPath, [script], options);
      assert.ok(fs.readFileSync(path.join(desktop, 'icon_round.png')).equals(rootIcon));
      assert.equal(fs.readFileSync(path.join(desktop, 'icon.ico')).readUInt16LE(2), 1);

      const localWork = Buffer.from('local-work-must-survive');
      fs.writeFileSync(path.join(desktop, 'icon_round.png'), localWork);
      assert.throws(() => execFileSync(process.execPath, [script], options));
      assert.ok(fs.readFileSync(path.join(desktop, 'icon_round.png')).equals(localWork));
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  });
});
