const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const desktop = path.join(__dirname, '..');
const renderer = fs.readFileSync(path.join(desktop, 'renderer.js'), 'utf8');
const updateModalSource = fs.readFileSync(path.join(desktop, 'features-014.js'), 'utf8');

function makeClassList(initial = []) {
  const values = new Set(initial);
  return {
    add: (...names) => names.forEach(name => values.add(name)),
    remove: (...names) => names.forEach(name => values.delete(name)),
    contains: name => values.has(name),
    toggle: (name, force) => {
      const enabled = force === undefined ? !values.has(name) : Boolean(force);
      if (enabled) values.add(name); else values.delete(name);
      return enabled;
    }
  };
}

function makeElement(id) {
  const listeners = {};
  return {
    id,
    textContent: '',
    disabled: false,
    classList: makeClassList(id === 'updateReadyModal' ? ['hidden'] : []),
    listeners,
    addEventListener(type, callback) { listeners[type] = callback; },
    async dispatchClick() { return listeners.click ? listeners.click({ target: this }) : undefined; }
  };
}

function elementFactory() {
  const elements = new Map();
  return {
    elements,
    get(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    }
  };
}

class FakeCustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
}

function loadUpdateModal(installResult = { ok: true }) {
  const factory = elementFactory();
  const listeners = {};
  const installCalls = [];
  const document = {
    getElementById: id => factory.get(id),
    querySelectorAll: () => []
  };
  const window = {
    neoBrowser: {
      onOpenPasswordSettings() {},
      onDownloadsChanged() {},
      onPasswordsChanged() {},
      async installUpdate() {
        installCalls.push('install');
        return installResult;
      }
    },
    neoSetModalOpen() {},
    addEventListener(type, callback) { listeners[type] = callback; },
    dispatchEvent(event) {
      if (listeners[event.type]) listeners[event.type](event);
    }
  };
  vm.runInNewContext(updateModalSource, { window, document, CustomEvent: FakeCustomEvent, console });
  return {
    element: id => factory.get(id),
    installCalls,
    emit(state) {
      window.dispatchEvent(new FakeCustomEvent('neo-updater-state', { detail: state }));
    }
  };
}

function loadRendererUpdater() {
  const start = renderer.indexOf('const updateStatusElement');
  const end = renderer.indexOf('/* NeoFind Browser: built-in interface languages', start);
  assert.ok(start >= 0 && end > start, 'renderer updater block must be present');
  const factory = elementFactory();
  const calls = { check: 0, install: 0 };
  let updaterListener;
  const document = { getElementById: id => factory.get(id) };
  const window = {
    neoBrowser: {
      getVersion: async () => '1.0.0',
      onUpdaterState(callback) { updaterListener = callback; },
      async checkForUpdates() {
        calls.check += 1;
        return { status: 'current', message: 'Already current.' };
      },
      async installUpdate() {
        calls.install += 1;
        return { ok: true };
      }
    },
    dispatchEvent() {}
  };
  vm.runInNewContext(renderer.slice(start, end), {
    window,
    document,
    CustomEvent: FakeCustomEvent,
    console
  });
  return {
    calls,
    button: factory.get('checkUpdatesButton'),
    emit(state) { updaterListener(state); },
    click: () => factory.get('checkUpdatesButton').dispatchClick()
  };
}

describe('settings update action', () => {
  it('installs a downloaded update instead of checking again', async () => {
    const flow = loadRendererUpdater();
    flow.emit({ status: 'downloaded', version: '2.0.0', message: 'Ready.' });
    assert.equal(flow.button.textContent, 'Install update');
    await flow.click();
    assert.equal(flow.calls.install, 1);
    assert.equal(flow.calls.check, 0);
  });

  it('checks for updates when no downloaded update is ready', async () => {
    const flow = loadRendererUpdater();
    flow.emit({ status: 'available', version: '2.0.0', message: 'Downloading.' });
    await flow.click();
    assert.equal(flow.calls.check, 1);
    assert.equal(flow.calls.install, 0);
  });
});

describe('update ready modal', () => {
  it('does not pretend to install before the download finishes', async () => {
    const flow = loadUpdateModal();
    flow.emit({ status: 'available', version: '2.0.0' });
    const button = flow.element('updateNow');
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, 'Downloading...');
    await button.dispatchClick();
    assert.equal(flow.installCalls.length, 0);
    assert.equal(flow.element('updateReadyModal').classList.contains('hidden'), false);
    assert.match(flow.element('updateReadyMessage').textContent, /not downloaded yet/i);
  });

  it('dismisses available and downloaded states independently', async () => {
    const flow = loadUpdateModal();
    flow.emit({ status: 'available', version: '2.0.0' });
    await flow.element('updateNotNow').dispatchClick();
    assert.equal(flow.element('updateReadyModal').classList.contains('hidden'), true);

    flow.emit({ status: 'downloading', percent: 50 });
    assert.equal(flow.element('updateReadyModal').classList.contains('hidden'), true);

    flow.emit({ status: 'downloaded', version: '2.0.0' });
    assert.equal(flow.element('updateReadyModal').classList.contains('hidden'), false);
    assert.equal(flow.element('updateNow').disabled, false);
    assert.equal(flow.element('updateNow').textContent, 'Install update');

    await flow.element('updateNotNow').dispatchClick();
    flow.emit({ status: 'downloaded', version: '2.0.0' });
    assert.equal(flow.element('updateReadyModal').classList.contains('hidden'), true);
  });

  it('installs only the downloaded version', async () => {
    const flow = loadUpdateModal();
    flow.emit({ status: 'downloaded', version: '2.0.0' });
    await flow.element('updateNow').dispatchClick();
    assert.deepEqual(flow.installCalls, ['install']);
    assert.equal(flow.element('updateReadyModal').classList.contains('hidden'), true);
  });

  it('keeps the modal open and reports an installation refusal', async () => {
    const flow = loadUpdateModal({ ok: false, message: 'Packaged app required.' });
    flow.emit({ status: 'downloaded', version: '2.0.0' });
    await flow.element('updateNow').dispatchClick();
    assert.equal(flow.element('updateReadyModal').classList.contains('hidden'), false);
    assert.equal(flow.element('updateReadyMessage').textContent, 'Packaged app required.');
    assert.equal(flow.element('updateNow').disabled, false);
  });
});
