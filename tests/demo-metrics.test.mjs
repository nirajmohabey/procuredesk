import test from 'node:test';
import assert from 'node:assert/strict';
import { startDemoMetrics } from '../lib/demo-metrics.ts';

const origin = 'https://procuredesk-xi.vercel.app';
const portfolio = 'https://portfolio-niraj-mohabeys-projects.vercel.app';
function storage() {
  const values = new Map();
  return { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
}

function fixture() {
  const messages = [];
  const frames = new Set();
  const clicks = new Set();
  class Element {
    constructor(action) { this.action = action; }
    closest() { return this; }
    getAttribute(key) { return key === 'data-demo-action' ? this.action : null; }
  }
  const browser = {
    Element, crypto, location: new URL(origin + '/?private=secret'), navigator: {},
    localStorage: storage(), sessionStorage: storage(),
    document: {
      referrer: portfolio + '/private',
      addEventListener: (_, cb) => clicks.add(cb), removeEventListener: (_, cb) => clicks.delete(cb),
      body: { appendChild: frame => frames.add(frame) },
      createElement: () => ({
        style: {}, addEventListener(_, cb) { this.load = cb; }, remove() { frames.delete(this); },
        contentWindow: { postMessage(message, target) {
          assert.equal(target, portfolio);
          assert.equal(message.channel, 'portfolio-demo-v1');
          messages.push(message);
        } },
      }),
    },
  };
  const click = action => clicks.forEach(cb => cb({ target: new Element(action) }));
  return { browser, frames, messages, click };
}

test('only fixed demo actions and paths cross the frame, including before the receiver is ready', () => {
  const { browser, frames, messages, click } = fixture();
  const stop = startDemoMetrics(browser, '/', false);
  const [frame] = frames;
  assert.equal(frame.src, portfolio + '/demo-metrics.html');
  assert.equal(frame.referrerPolicy, 'no-referrer');
  assert.equal(frame.height, '1');
  click('lab');
  click('secret');
  click('ci_results');
  assert.equal(messages.length, 0);
  frame.load();
  click('open_guide');
  stop();
  click('requests');
  assert.equal(frames.size, 0);
  const close = startDemoMetrics(browser, '/recovery', true);
  frames.forEach(item => item.load());
  click('budgets');
  click('recorded_run');
  close();
  assert.deepEqual(messages.map(m => m.action || m.type), ['open', 'lab', 'open_guide', 'open', 'recorded_run']);
  assert.deepEqual(messages.filter(m => m.type === 'open').map(m => [m.path, m.fromPortfolio, m.internal]), [
    ['/', true, false], ['/recovery', false, true],
  ]);
  assert.ok(messages[0].clientId);
  assert.equal(messages[0].clientId, messages[3].clientId);
  assert.doesNotMatch(JSON.stringify(messages), /secret|private/);
});

test('direct and same-origin document loads are distinguished on recovery', () => {
  for (const [referrer, internal] of [['', false], [origin + '/', true], [origin + '.invalid/', false]]) {
    const { browser, frames, messages } = fixture();
    browser.document.referrer = referrer;
    startDemoMetrics(browser, '/recovery', false);
    frames.forEach(item => item.load());
    assert.equal(messages[0].internal, internal);
    assert.equal(messages[0].fromPortfolio, false);
  }
});

test('opt-outs, blocked storage, other hosts and unknown paths skip collection', () => {
  for (const configure of [
    b => { b.navigator.doNotTrack = '1'; },
    b => { b.navigator.globalPrivacyControl = true; },
    b => { b.localStorage.setItem('portfolio.analytics.excluded', '1'); },
    b => { b.sessionStorage.getItem = () => { throw Error('blocked'); }; },
    b => { b.location = new URL('https://preview.invalid/'); },
    b => { b.location.hash = '#analytics-excluded'; },
  ]) {
    const { browser, frames } = fixture();
    startDemoMetrics(browser, '/unknown', false);
    configure(browser);
    startDemoMetrics(browser, '/recovery', false);
    browser.location.hash = '';
    startDemoMetrics(browser, '/', true);
    assert.equal(frames.size, 0);
    assert.equal(browser.localStorage.getItem('portfolio.demo.client'), undefined);
  }
});
