const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  evaluateExpression,
  createStopwatch
} = require('../features-017.js');

describe('calculator expression parser', () => {
  it('supports operators, precedence, unary signs and decimal numbers', () => {
    assert.equal(evaluateExpression('2 + 3 * 4'), 14);
    assert.equal(evaluateExpression('20 / 4 - 2'), 3);
    assert.equal(evaluateExpression('20 % 6'), 2);
    assert.equal(evaluateExpression('-2 * 3 + +4'), -2);
    assert.equal(evaluateExpression('2 * -3'), -6);
    assert.equal(evaluateExpression('.5 + 1.25'), 1.75);
    assert.equal(evaluateExpression('5. + 1'), 6);
  });

  it('supports nested parentheses', () => {
    assert.equal(evaluateExpression('(2 + 3) * (4 - 1)'), 15);
    assert.equal(evaluateExpression('((8)) / 2'), 4);
    assert.equal(evaluateExpression('2 * (3 + (4 * 2))'), 22);
  });

  it('rejects malformed, non-finite and code-like expressions', () => {
    const invalid = [
      '', '   ', '2 +', '(2 + 3', '2 + 3)', '()', '2 ** 3',
      '2(3)', '1..2', '.', '2 / 0', '2 % 0', '2;3',
      'alert(1)', 'globalThis.process.exit()', '1e3',
      '('.repeat(70) + '1' + ')'.repeat(70)
    ];
    for (const expression of invalid) {
      assert.throws(() => evaluateExpression(expression), /Invalid expression/, expression);
    }
  });

  it('keeps the existing CSP without dynamic code generation', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'features-017.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '..', 'ui.html'), 'utf8');
    const csp = ui.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
    assert.ok(csp, 'UI CSP meta tag must exist');
    assert.match(csp[1], /script-src 'self'/);
    assert.doesNotMatch(csp[1], /unsafe-eval/);
    assert.doesNotMatch(source, /\bFunction\s*\(|\beval\s*\(/);
  });
});

describe('stopwatch elapsed time', () => {
  it('accumulates 5 seconds before pause and 3 seconds after resume', () => {
    let time = 0;
    let nextIdentifier = 1;
    const tasks = new Map();
    const ticks = [];
    const stopwatch = createStopwatch({
      now: () => time,
      setInterval: (callback, delay) => {
        const identifier = nextIdentifier++;
        tasks.set(identifier, { callback, delay });
        return identifier;
      },
      clearInterval: identifier => tasks.delete(identifier),
      onTick: value => ticks.push(value)
    });
    const advance = milliseconds => {
      time += milliseconds;
      for (const task of [...tasks.values()]) task.callback();
    };

    assert.equal(stopwatch.toggle(), true);
    advance(5000);
    assert.equal(stopwatch.getElapsed(), 5000);

    assert.equal(stopwatch.toggle(), false);
    assert.equal(stopwatch.getElapsed(), 5000);
    advance(2000);
    assert.equal(stopwatch.getElapsed(), 5000, 'paused time must not be counted');

    assert.equal(stopwatch.toggle(), true);
    advance(3000);
    assert.equal(stopwatch.getElapsed(), 8000);
    assert.equal(ticks.at(-1), 8000);
    assert.equal((ticks.at(-1) / 1000).toFixed(1) + ' s', '8.0 s');

    stopwatch.toggle();
    advance(1000);
    assert.equal(stopwatch.getElapsed(), 8000);
    stopwatch.reset();
    assert.equal(stopwatch.getElapsed(), 0);
    assert.equal(stopwatch.isRunning(), false);
    assert.equal(tasks.size, 0);
  });
});
