import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_TEXT_LIMIT,
  MaxApi,
  MaxApiError,
  inspectMaxCredential,
  isMaxBotMentioned,
  normalizeMaxTarget,
  normalizeMaxUpdate,
  splitMaxText,
} from '../../../src/channels/max/max-api.mjs';

const BOT_ID = 777;
const BOT_USERNAME = 'dsh_bot';

function directUpdate({ text = 'привет', mid = 'mid-1', senderId = 42, recipientId = 100 } = {}) {
  return {
    update_type: 'message_created',
    timestamp: 1_760_000_000_000,
    message: {
      sender: { user_id: senderId, first_name: 'Иван', is_bot: false },
      recipient: { chat_id: 0, chat_type: 'dialog', user_id: recipientId },
      timestamp: 1_760_000_000_000,
      body: { mid, seq: 1, text },
    },
  };
}

function groupUpdate({ text = 'вопрос', mid = 'mid-2', markup = [], chatId = 500, chatType = 'chat' } = {}) {
  return {
    update_type: 'message_created',
    timestamp: 1_760_000_000_000,
    message: {
      sender: { user_id: 42, first_name: 'Иван', is_bot: false },
      recipient: { chat_id: chatId, chat_type: chatType },
      body: { mid, seq: 2, text, markup },
    },
  };
}

test('normalizes a direct MAX dialog into a reply target', () => {
  const message = normalizeMaxUpdate(directUpdate(), { botId: BOT_ID, botUsername: BOT_USERNAME });
  assert.equal(message.kind, 'direct');
  assert.equal(message.conversationId, 'user:100');
  assert.equal(message.messageId, 'mid-1');
  assert.equal(message.senderId, '42');
  assert.equal(message.senderName, 'Иван');
  assert.equal(message.content, 'привет');
  assert.equal(message.addressed, true);
  assert.deepEqual(message.replyTarget, { userId: 100 });
  assert.deepEqual(message.connectionTestTarget, { userId: 100 });
  assert.equal(message.receivedAt, new Date(1_760_000_000_000).toISOString());
});

test('a group message is addressed only when the bot is mentioned', () => {
  const silent = normalizeMaxUpdate(groupUpdate(), { botId: BOT_ID, botUsername: BOT_USERNAME });
  assert.equal(silent.kind, 'group');
  assert.equal(silent.conversationId, 'chat:500');
  assert.equal(silent.addressed, false);
  assert.deepEqual(silent.replyTarget, { chatId: 500, chatType: 'chat' });

  const byMarkup = normalizeMaxUpdate(groupUpdate({
    text: '@dsh_bot как дела?',
    markup: [{ type: 'user_mention', user_id: BOT_ID }],
  }), { botId: BOT_ID, botUsername: BOT_USERNAME });
  assert.equal(byMarkup.addressed, true);
  // The mention is how the message reached the bot; it is not part of the prompt.
  assert.equal(byMarkup.content, 'как дела?');

  const byLink = normalizeMaxUpdate(groupUpdate({
    text: 'эй @dsh_bot, ответь',
    markup: [{ type: 'user_mention', user_link: '@dsh_bot' }],
  }), { botId: BOT_ID, botUsername: BOT_USERNAME });
  assert.equal(byLink.addressed, true);
  assert.equal(byLink.content, 'эй, ответь');

  // A channel post is still a group conversation but keeps its channel type so
  // the bridge can refuse it where a channel cannot be answered.
  const channel = normalizeMaxUpdate(groupUpdate({ chatType: 'channel', text: '@dsh_bot hi' }), {
    botId: BOT_ID,
    botUsername: BOT_USERNAME,
  });
  assert.deepEqual(channel.replyTarget, { chatId: 500, chatType: 'channel' });
});

test('mention detection accepts markup ids and @username text only', () => {
  assert.equal(isMaxBotMentioned({ body: { markup: [{ type: 'user_mention', user_id: 777 }] } }, {
    botId: BOT_ID,
    botUsername: BOT_USERNAME,
  }), true);
  assert.equal(isMaxBotMentioned({ body: { markup: [{ type: 'user_mention', user_id: 778 }], text: 'привет' } }, {
    botId: BOT_ID,
    botUsername: BOT_USERNAME,
  }), false);
  // "@dsh_bot2" must not count as a mention of "@dsh_bot".
  assert.equal(isMaxBotMentioned({ body: { text: 'привет @dsh_bot2' } }, {
    botId: BOT_ID,
    botUsername: BOT_USERNAME,
  }), false);
  assert.equal(isMaxBotMentioned({ body: { text: '@DSH_BOT привет' } }, {
    botId: BOT_ID,
    botUsername: BOT_USERNAME,
  }), true);
});

test('bot_started becomes an addressed /start turn with a test target', () => {
  const message = normalizeMaxUpdate({
    update_type: 'bot_started',
    timestamp: 1_760_000_000_000,
    chat_id: 100,
    user: { user_id: 42, first_name: 'Иван' },
  }, { botId: BOT_ID, botUsername: BOT_USERNAME });
  assert.equal(message.content, '/start');
  assert.equal(message.kind, 'direct');
  assert.equal(message.addressed, true);
  assert.deepEqual(message.replyTarget, { userId: 100 });
  assert.deepEqual(message.connectionTestTarget, { userId: 100 });
});

test('ignores bot senders, its own echoes, empty text and unknown updates', () => {
  const echo = directUpdate();
  echo.message.sender.user_id = BOT_ID;
  assert.equal(normalizeMaxUpdate(echo, { botId: BOT_ID, botUsername: BOT_USERNAME }), null);

  const botSender = directUpdate();
  botSender.message.sender.is_bot = true;
  assert.equal(normalizeMaxUpdate(botSender, { botId: BOT_ID, botUsername: BOT_USERNAME }), null);

  assert.equal(normalizeMaxUpdate(directUpdate({ text: '   ' }), {}), null);
  assert.equal(normalizeMaxUpdate({ update_type: 'message_callback' }, {}), null);
  assert.equal(normalizeMaxUpdate(null, {}), null);
});

test('splits long answers at newlines before the platform limit', () => {
  assert.deepEqual(splitMaxText('короткий'), ['короткий']);
  assert.deepEqual(splitMaxText(''), []);
  const line = 'x'.repeat(100);
  const text = Array.from({ length: 60 }, () => line).join('\n');
  const chunks = splitMaxText(text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= MAX_TEXT_LIMIT));
  assert.equal(chunks.join('\n').replace(/\n+/g, '\n'), text.replace(/\n+/g, '\n'));
  // A single over-long line is cut at the limit instead of being dropped.
  const unbroken = splitMaxText('y'.repeat(MAX_TEXT_LIMIT + 10));
  assert.equal(unbroken.length, 2);
  assert.equal(unbroken[0].length, MAX_TEXT_LIMIT);
});

test('normalizes chat and user targets and refuses mixed ones', () => {
  assert.deepEqual(normalizeMaxTarget('chat:123'), { chatId: 123 });
  assert.deepEqual(normalizeMaxTarget('user:7'), { userId: 7 });
  assert.deepEqual(normalizeMaxTarget({ userId: '7' }), { userId: 7 });
  assert.throws(() => normalizeMaxTarget({ chatId: 1, userId: 2 }), /must not mix/);
  assert.throws(() => normalizeMaxTarget({}), /required/);
  assert.throws(() => normalizeMaxTarget('123'), /chat or user id/);
});

function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  return { calls, fetchImpl };
}

test('sends text to the user id from the target with the raw access token', async () => {
  const { calls, fetchImpl } = recordingFetch(async () => new Response(
    JSON.stringify({ message: { body: { mid: 'out-1', text: 'ok' } } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ));
  const api = new MaxApi({ accessToken: 'secret-token', fetchImpl, baseUrl: 'https://max.test' });
  const message = await api.sendMessage({ userId: 100, text: 'ответ', format: 'markdown' });
  assert.equal(message.body.mid, 'out-1');
  const [call] = calls;
  assert.equal(call.url, 'https://max.test/messages?user_id=100');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers.Authorization, 'secret-token');
  assert.deepEqual(JSON.parse(call.init.body), { text: 'ответ', format: 'markdown' });
});

test('reads the update marker and joins the requested update types', async () => {
  const { calls, fetchImpl } = recordingFetch(async () => new Response(
    JSON.stringify({ updates: [], marker: 91 }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ));
  const api = new MaxApi({ accessToken: 'secret-token', fetchImpl, baseUrl: 'https://max.test' });
  const result = await api.getUpdates({ marker: 90, timeout: 5, types: ['message_created', 'bot_started'] });
  assert.deepEqual(result, { updates: [], marker: 91 });
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/updates');
  assert.equal(url.searchParams.get('marker'), '90');
  assert.equal(url.searchParams.get('timeout'), '5');
  assert.equal(url.searchParams.get('types'), 'message_created,bot_started');
});

test('surfaces a MAX success:false body as a MaxApiError with its code', async () => {
  const { fetchImpl } = recordingFetch(async () => new Response(
    JSON.stringify({ success: false, code: 'chat.not_found', message: 'Chat not found' }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ));
  const api = new MaxApi({ accessToken: 'secret-token', fetchImpl, baseUrl: 'https://max.test' });
  await assert.rejects(api.sendMessage({ chatId: 5, text: 'hi' }), (error) => {
    assert.ok(error instanceof MaxApiError);
    assert.equal(error.code, 'chat.not_found');
    assert.match(error.message, /Chat not found/);
    return true;
  });
});

test('a rejected token becomes a fixable credential error', async () => {
  const { fetchImpl } = recordingFetch(async () => new Response(
    JSON.stringify({ code: 'verify.token', message: 'Invalid access_token' }),
    { status: 401, headers: { 'content-type': 'application/json' } },
  ));
  await assert.rejects(inspectMaxCredential('bad-token', { fetchImpl, baseUrl: 'https://max.test' }), (error) => {
    assert.ok(!(error instanceof MaxApiError));
    assert.match(error.message, /Access Token/);
    return true;
  });
});

test('inspects a valid token into a bot identity', async () => {
  const { fetchImpl } = recordingFetch(async () => new Response(
    JSON.stringify({ user_id: 4321, name: 'DSH Max', username: 'dshmax' }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ));
  assert.deepEqual(await inspectMaxCredential('token', { fetchImpl, baseUrl: 'https://max.test' }), {
    platformId: '4321',
    name: 'DSH Max',
    username: 'dshmax',
  });
});