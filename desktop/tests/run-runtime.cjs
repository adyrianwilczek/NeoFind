const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const electronPath = require('electron');
if (typeof electronPath !== 'string' || !fs.existsSync(electronPath)) {
  throw new Error('Electron binary is missing. Install the desktop dependency before running runtime tests.');
}

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neofind-runtime-'));
const userData = path.join(temporaryRoot, 'profile');
const downloads = path.join(temporaryRoot, 'Downloads');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(downloads, { recursive: true });
fs.writeFileSync(path.join(userData, 'browser-session.json'), JSON.stringify({
  tabs: [{ url: 'https://example.invalid/?token=runtime-secret', title: 'Must not restore', isHomeTab: false, pinned: false }],
  activeIndex: 0
}));
fs.writeFileSync(path.join(downloads, 'sentinel.txt'), 'downloaded files must survive');

const server = http.createServer((request, response) => {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end('<!doctype html><html><head><meta charset="utf-8"><title>NeoFind runtime test</title></head><body><p>Local runtime test</p></body></html>');
});

function runPhase(phase, baseUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(electronPath, [path.join(__dirname, 'personalization.runtime.cjs'), phase], {
      env: {
        ...process.env,
        NEOFIND_RUNTIME_TEST: '1',
        NEOFIND_TEST_USERDATA: userData,
        NEOFIND_TEST_DOWNLOADS: downloads,
        NEOFIND_TEST_BASE_URL: baseUrl
      },
      stdio: ['ignore', 'inherit', 'inherit']
    });
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`${phase} timed out`));
    }, 90000);
    child.once('error', error => finish(error));
    child.once('exit', (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(`${phase} exited with code ${code} and signal ${signal}`));
    });
  });
}

server.listen(0, 'localhost', async () => {
  const baseUrl = `http://localhost:${server.address().port}`;
  try {
    await runPhase('phase1', baseUrl);
    // Force legacy migration on the second launch while preserving the recent-site
    // file and the file:// localStorage profile for persistence checks.
    fs.rmSync(path.join(userData, 'personalization.json'), { force: true });
    await runPhase('phase2', baseUrl);
    console.log(`RUNTIME_OK profile=${userData}`);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  } catch (error) {
    console.error(`RUNTIME_FAILED ${error && error.stack || error}`);
    console.error(`Temporary profile retained for diagnosis: ${temporaryRoot}`);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
