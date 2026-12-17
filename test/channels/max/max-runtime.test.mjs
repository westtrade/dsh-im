import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MaxRuntime, maxCommandMenu } from '../../../src/channels/max/runtime.mjs';
import { MaxStateStore } from '../../../src/channels/max/state-store.mjs';

const directories = new Set();

async function makeState() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-max-runtime-'));
  directories.add(directory);
  const path = join(directory, 'state.json');
  return { path, state: await new MaxStateStore(path).load() };
}

after(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function eventually(predicate, label, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error(`condition was never reached: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function directUpdate({ mid = 'mid-1', text = 'привет', userId = 100 } = {}) {
  return {
    update_type: 'message_created',
    timestamp: 1_760_000_000_000,
    message: {
      sender: { user_id: 42, first_name: 'Иван' },
      recipient: { chat_id: 0, chat_type: 'dialog', user_id: userId },
      body: { mid, seq: 1, text },
    },
  };
}

function createFixture({ primeMarker = 10, batches = [] } = {}) {
  const calls = { getUpdates: [], sendMessage: [], setCommands: [], answerCallback: [], sendAction: [] };
  const accepted = [];
  const queue = [...batches];
  const pendings = new Set();
  const api = {
    getMe: async () => ({ user_id: 777, name: 'DSH Max', username: 'dsh_bot' }),
    getUpdates: ({ marker = null, timeout = 25, signal } = {}) => {
      calls.getUpdates.push({ marker, timeout });
      if (timeout === 0) return Promise.resolve({ updates: [], marker: primeMarker });
      if (queue.length > 0) return Promise.resolve(queue.shift());
      return new Promise((resolve) => {
        const entry = { resolve: () => resolve({ updates: [], marker: null }) };
        pendings.add(entry);
        signal?.addEventListener('abort', () => {
          pendings.delete(entry);
          entry.resolve();
        }, { once: true });
      });
    },
    sendMessage: async (payload) => { calls.sendMessage.push(payload); return { body: { mid: 'out' } }; },
    setCommands: async (payload) => { calls.setCommands.push(payload); return { sent: true }; },
    answerCallback: async (payload) => { calls.answerCallback.push(payload); return {}; },
    sendAction: async (payload) => { calls.sendAction.push(payload); return {}; },
  };
  const harness = { ensureRunning: async () => ({ ready: true }) };
  const createBridge = () => ({
    accept: async (message) => { accepted.push(message); },
  });
  return { api, harness, createBridge, calls, accepted, pendings };
}

function createRuntime({ fixture, state, config = {} }) {
  return new MaxRuntime({
    config: { botId: 'max_bot', platformId: '777', username: 'dsh_bot', ...config },
    token: 'secret-token',
    harness: fixture.harness,
    state,
    createApi: () => fixture.api,
    createBridge: fixture.createBridge,
    logger: { info() {}, warn() {} },
  });
}

test('primes before the first poll so backlog turns are not answered', async () => {
  const { state } = await makeState();
  const fixture = createFixture({ primeMarker: 10 });
  const runtime = createRuntime({ fixture, state });
  try {
    await runtime.start();
    await eventually(() => fixture.calls.getUpdates.some((call) => call.timeout === 25), 'long poll started');
    assert.equal(fixture.calls.getUpdates[0].timeout, 0);
    assert.equal(fixture.calls.getUpdates[0].marker, null);
    assert.equal(state.cursor(), 10);
    assert.equal(runtime.status.ready, true);
    // The platform-side command menu is pushed once the bot is connected.
    await eventually(() => fixture.calls.setCommands.length > 0, 'command menu');
    assert.ok(fixture.calls.setCommands[0].commands.every((command) => !command.name.startsWith('/')));
  } finally {
    await runtime.stop();
  }
});

test('delivers each update once and persists the marker', async () => {
  const { path, state } = await makeState();
  const fixture = createFixture({
    batches: [
      { updates: [directUpdate()], marker: 11 },
      { updates: [directUpdate()], marker: 12 },
      { updates: [], marker: null },
    ],
  });
  const runtime = createRuntime({ fixture, state });
  try {
    await runtime.start();
    await eventually(() => fixture.accepted.length >= 1, 'first turn accepted');
    await eventually(() => fixture.calls.getUpdates.filter((call) => call.timeout === 25).length >= 3, 'third poll');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(fixture.accepted.length, 1);
    assert.equal(fixture.accepted[0].content, 'привет');
    assert.deepEqual(fixture.accepted[0].replyTarget, { userId: 100 });
    assert.equal(state.cursor(), 12);
    const persisted = JSON.parse(await readFile(path, 'utf8'));
    assert.match(JSON.stringify(persisted), /12/);
    // Later polls send the marker the platform handed out last time.
    const pollMarkers = fixture.calls.getUpdates.filter((call) => call.timeout === 25).map((call) => call.marker);
    assert.deepEqual(pollMarkers.slice(0, 3), [10, 11, 12]);
  } finally {
    await runtime.stop();
  }
});

test('answers a stale callback without starting a turn', async () => {
  const { state } = await makeState();
  const fixture = createFixture({
    batches: [{ updates: [{ update_type: 'message_callback', callback: { callback_id: 'cb-1' } }], marker: 11 }],
  });
  const runtime = createRuntime({ fixture, state });
  try {
    await runtime.start();
    await eventually(() => fixture.calls.answerCallback.length === 1, 'callback acknowledged');
    assert.equal(fixture.calls.answerCallback[0].callbackId, 'cb-1');
    assert.equal(fixture.accepted.length, 0);
  } finally {
    await runtime.stop();
  }
});

test('sends proactive text to a chat route and refuses an unsupported one', async () => {
  const { state } = await makeState();
  const fixture = createFixture();
  const runtime = createRuntime({ fixture, state });
  try {
    await runtime.start();
    await runtime.sendProactiveText({ route: { chatId: '55' } }, 'напоминание');
    assert.equal(fixture.calls.sendMessage[0].chatId, '55');
    assert.equal(fixture.calls.sendMessage[0].text, 'напоминание');
    await assert.rejects(
      runtime.sendProactiveText({ route: { threadId: 'x' } }, 'текст'),
      (error) => error.code === 'invalid-target',
    );
  } finally {
    await runtime.stop();
  }
});

test('refuses a token that belongs to another bot', async () => {
  const { state } = await makeState();
  const fixture = createFixture();
  const runtime = createRuntime({ fixture, state, config: { platformId: '999' } });
  await assert.rejects(runtime.start(), /different bot/);
  assert.equal(runtime.status.ready, false);
  assert.equal(fixture.calls.getUpdates.length, 0);
});

test('the command menu lists MAX-visible commands without aliases', () => {
  const menu = maxCommandMenu();
  const names = menu.map((command) => command.name);
  assert.ok(names.includes('new'));
  assert.ok(names.includes('workspace'));
  assert.ok(!names.includes('ws'));
  assert.ok(menu.every((command) => command.description.length > 0 && command.description.length <= 128));
});