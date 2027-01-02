const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const readJson = file => JSON.parse(read(file));
const workflow = file => read(`.github/workflows/${file}`);

function ok(value, message) {
  assert.ok(value, message);
}

describe('CI safety contracts', () => {
  it('builds on main without publishing and releases only a matching version tag', () => {
    const source = workflow('build-neofind-browser.yml');
    const buildJob = source.slice(source.indexOf('  build-windows:'), source.indexOf('  publish-release:'));
    const publishJob = source.slice(source.indexOf('  publish-release:'));

    ok(buildJob.includes('run: npm test'), 'build must run desktop unit tests');
    ok(buildJob.includes('run: npm run test:runtime'), 'build must run Electron runtime tests');
    ok(buildJob.includes('run: npm run build:win'), 'build must use the non-publishing build script');
    ok(!buildJob.includes('action-gh-release'), 'build job must not publish a release');
    ok(!buildJob.includes('contents: write'), 'build job must not have write permission');
    ok(source.includes('"icon_round.png"'), 'root icon changes must trigger a build');

    ok(publishJob.includes("if: startsWith(github.ref, 'refs/tags/neofind-browser-v')"), 'release must be tag-only');
    ok(publishJob.includes('needs: build-windows'), 'release must depend on the tested build');
    ok(publishJob.includes('EXPECTED_TAG: neofind-browser-v${{ needs.build-windows.outputs.version }}'), 'expected tag must come from the tested version');
    ok(publishJob.includes('tag_name: ${{ github.ref_name }}'), 'release must use the verified tag');
    ok(publishJob.includes('overwrite_files: false'), 'release assets must not be overwritten');
    ok(!source.includes('overwrite_files: true'), 'overwriting release assets is forbidden');
    ok(!source.includes("'main' &&"), 'main must not be used as a release tag');
  });

  it('runs relevant tests before every deployment', () => {
    const firestore = workflow('deploy-firestore-rules.yml');
    ok(firestore.includes('run: npm run test:firestore'), 'Firestore deploy needs rules tests');
    ok(firestore.indexOf('run: npm run test:firestore') < firestore.indexOf('google-github-actions/auth'), 'Firestore tests must run before authentication');
    ok(firestore.includes('"firestore.indexes.json"'), 'index changes must trigger deployment');
    ok(firestore.includes('firestore:rules,firestore:indexes'), 'deploy must include rules and indexes');
    ok(firestore.includes('npx --no-install firebase deploy'), 'Firestore deploy must use the locked CLI');

    const functions = workflow('deploy-custom-shop-functions.yml');
    ok(functions.includes('run: npm run test:backend-safe'), 'Functions deploy needs safety tests');
    ok(functions.indexOf('run: npm run test:backend-safe') < functions.indexOf('google-github-actions/auth'), 'Functions tests must run before authentication');
    ok(functions.includes('node-version: 20'), 'Functions dependencies must be installed with their declared runtime');
    ok(functions.includes('node-version: 26'), 'root tests and CLI need a supported modern Node');
    ok(functions.includes('npx --no-install firebase deploy'), 'Functions deploy must use the locked CLI');

    const worker = workflow('deploy-custom-shop-worker.yml');
    ok(worker.includes('run: npm run test:backend-safe'), 'Worker deploy needs safety tests');
    ok(worker.indexOf('run: npm run test:backend-safe') < worker.indexOf('wrangler deploy'), 'Worker tests must run before deployment');
    ok(worker.includes('wrangler@4.177.0'), 'Wrangler must be pinned');
    ok(!worker.includes('FIREBASE_'), 'disabled Worker must not receive Firebase secrets');
    ok(!worker.includes('secret put'), 'disabled Worker must not provision unused secrets');
  });

  it('runs the existing suites on push and pull requests', () => {
    const source = workflow('check-tests.yml');
    ok(source.includes('  pull_request:'), 'test workflow must run for pull requests');
    ok(source.includes('node-version: 26'), 'root tests must use a compatible Node');
    ok(source.includes('run: npm ci --engine-strict'), 'root install must enforce engines and the lockfile');
    ok(source.includes('run: npm run test:security'), 'security suite is missing');
    ok(source.includes('run: npm test'), 'desktop unit suite is missing');
    ok(source.includes('run: npm run test:runtime'), 'desktop runtime suite is missing');

    const workerCheck = workflow('check-custom-shop-worker.yml');
    ok(workerCheck.includes('  pull_request:'), 'Worker checks must run for pull requests');
    ok(workerCheck.includes('run: npm run test:backend-safe'), 'Worker check must execute behavior tests');
  });

  it('declares compatible runtimes and reproducible dependency trees', () => {
    const pkg = readJson('package.json');
    const lock = readJson('package-lock.json');
    ok(pkg.engines.node === '>=24.12.0', 'root engine does not match Firebase test dependencies');
    ok(lock.packages[''].engines.node === pkg.engines.node, 'root lockfile engine is out of sync');
    ok(fs.existsSync(path.join(root, 'desktop/package-lock.json')), 'desktop lockfile is missing');
    ok(fs.existsSync(path.join(root, 'functions/package-lock.json')), 'Functions lockfile is missing');
    ok(readJson('functions/package.json').engines.node === '20', 'Functions runtime changed unexpectedly');

    for (const file of ['build-neofind-browser.yml', 'deploy-firestore-rules.yml', 'deploy-custom-shop-functions.yml']) {
      const source = workflow(file);
      ok(source.includes('npm ci'), `${file} must use npm ci`);
      ok(!source.includes('run: npm install\n'), `${file} must not install an unlocked dependency tree`);
    }
  });

  it('checks every static HTML script block', () => {
    const source = workflow('check-syntax.yml');
    for (const file of ['index.html', 'app/index.html', 'awards.html', 'credits.html', 'desktop/ui.html', 'desktop/newtab.html']) {
      ok(source.includes(`"${file}"`), `${file} is missing from syntax checks`);
    }
  });

  it('keeps secrets, logs and private audits out of tracked files', () => {
    const ignore = read('.gitignore');
    for (const pattern of ['node_modules/', 'dist/', '.env', '.env.*', '!.env.example', '*.log', 'NEOFIND-AUDYT*.md']) {
      ok(ignore.split(/\r?\n/).includes(pattern), `missing .gitignore pattern: ${pattern}`);
    }

    const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean);
    const forbidden = tracked.filter(file =>
      /(^|\/)node_modules\//.test(file) ||
      /(^|\/)dist\//.test(file) ||
      /(^|\/)\.env(?:\..*)?$/.test(file) && !/(^|\/)\.env\.example$/.test(file) ||
      /(^|\/)NEOFIND-AUDYT[^/]*\.md$/.test(file) ||
      /\.log$/.test(file)
    );
    assert.deepEqual(forbidden, [], 'sensitive or generated files are tracked');
  });
});
