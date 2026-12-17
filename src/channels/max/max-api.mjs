// MAX Bot API (https://dev.max.ru/docs-api). The platform only exposes HTTPS
// calls: updates come from either long polling or a webhook. A desktop plugin
// has no public HTTPS endpoint, so this channel runs long polling and relies on
// MAX-side deduplication (`body.mid`, `callback_id`) for redelivered updates.

import { t } from '../shared/i18n.mjs';
import { MAX_TRUSTED_ROOT_CA } from './russian-trusted-ca.mjs';

export const MAX_API_BASE_URL = 'https://platform-api2.max.ru';
export const MAX_TEXT_LIMIT = 4000;
const DEFAULT_TIMEOUT_MS = 30_000;
// Long polling holds the request for `timeout` seconds server-side, so the HTTP
// timeout must stay comfortably above it.
const POLL_TIMEOUT_MS = 40_000;
const POLL_HOLD_SECONDS = 25;

// The MAX platform serves its API under the Russian Trusted Root CA (Минцифры),
// which most Linux trust stores do not carry. Wrap the global fetch with an
// undici dispatcher that trusts that root; without undici the wrapper degrades
// to plain fetch so NODE_EXTRA_CA_CERTS still works.
let maxDispatcher;
function maxFetch(url, init) {
  maxDispatcher ??= import('undici')
    .then(({ Agent }) => new Agent({ connect: { ca: MAX_TRUSTED_ROOT_CA } }))
    .catch(() => null);
  return maxDispatcher.then((agent) => (agent ? fetch(url, { ...init, dispatcher: agent }) : fetch(url, init)));
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function toId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'bigint' && value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  const text = cleanString(typeof value === 'string' ? value : null);
  if (!text || !/^\d{1,19}$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export class MaxApiError extends Error {
  constructor(message, { code = null, status = null } = {}) {
    super(message);
    this.name = 'MaxApiError';
    this.code = code;
    this.status = status;
  }
}

// MAX rejects bodies longer than MAX_TEXT_LIMIT characters. Split on the last
// newline that still fits, and fall back to a hard cut so no chunk is ever empty.
export function splitMaxText(text, limit = MAX_TEXT_LIMIT) {
  const value = typeof text === 'string' ? text : '';
  if (!value) return [];
  const bounded = Number.isSafeInteger(limit) && limit > 0 ? limit : MAX_TEXT_LIMIT;
  const chunks = [];
  let rest = value;
  while (rest.length > bounded) {
    const window = rest.slice(0, bounded);
    const newline = window.lastIndexOf('\n');
    const cut = newline > bounded * 0.5 ? newline : bounded;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function normalizeMaxTarget(value) {
  if (typeof value === 'string') {
    const match = /^(?:chat|user):(\d{1,19})$/.exec(value.trim());
    if (!match) throw new TypeError('Max target must be a chat or user id');
    const id = toId(match[1]);
    if (!id) throw new TypeError('Max target must be a chat or user id');
    return match[0].startsWith('chat:') ? Object.freeze({ chatId: id }) : Object.freeze({ userId: id });
  }
  const chatId = toId(value?.chatId);
  const userId = toId(value?.userId);
  if (chatId == null && userId == null) throw new TypeError('Max chat id or user id is required');
  if (chatId != null && userId != null) throw new TypeError('Max target must not mix chat id and user id');
  return Object.freeze(chatId != null ? { chatId } : { userId });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMentionsUsername(text, username) {
  const name = cleanString(username);
  if (!name || !text) return false;
  return new RegExp(`(^|[^\\w@])@${escapeRegExp(name)}(?![\\w])`, 'i').test(text);
}

function stripUsernameMention(text, username) {
  const name = cleanString(username);
  if (!name) return text;
  return String(text)
    .replace(new RegExp(`@${escapeRegExp(name)}(?![\\w])`, 'gi'), ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

// MAX has no dedicated "mentioned" flag: a mention is a markup element of type
// `user_mention` with either the bot's numeric id or its @username link.
export function isMaxBotMentioned(message, { botId, botUsername } = {}) {
  const markup = Array.isArray(message?.body?.markup) ? message.body.markup : [];
  const id = toId(botId);
  for (const element of markup) {
    if (element?.type !== 'user_mention') continue;
    if (id != null && toId(element.user_id) === id) return true;
    if (element.user_link && botUsername
      && String(element.user_link).replace(/^@/, '').toLowerCase() === String(botUsername).toLowerCase()) return true;
  }
  return textMentionsUsername(message?.body?.text, botUsername);
}

function senderDisplayName(sender) {
  const name = [cleanString(sender?.first_name), cleanString(sender?.last_name)].filter(Boolean).join(' ');
  return name || cleanString(sender?.username) || String(sender?.user_id ?? '');
}

function receivedAt(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function normalizeMaxUpdate(update, { botId, botUsername } = {}) {
  if (!update || typeof update !== 'object') return null;
  if (update.update_type === 'bot_started') {
    const chatId = toId(update.chat_id);
    const senderId = toId(update.user?.user_id);
    if (chatId == null || senderId == null) return null;
    const replyTarget = Object.freeze({ userId: senderId });
    return Object.freeze({
      messageId: `started:${chatId}:${senderId}:${Number(update.timestamp) || 0}`,
      providerMessageId: null,
      conversationId: `user:${senderId}`,
      kind: 'direct',
      senderId: String(senderId),
      senderName: senderDisplayName(update.user),
      content: '/start',
      addressed: true,
      replyTarget,
      connectionTestTarget: replyTarget,
      ...(receivedAt(update.timestamp) ? { receivedAt: receivedAt(update.timestamp) } : {}),
    });
  }
  if (update.update_type !== 'message_created') return null;
  const message = update.message;
  const body = message?.body;
  const mid = cleanString(body?.mid);
  const sender = message?.sender;
  if (!mid || !sender || sender.is_bot === true) return null;
  const senderId = toId(sender.user_id);
  if (senderId == null) return null;
  if (botId != null && senderId === toId(botId)) return null;
  const text = cleanString(body.text);
  if (!text) return null;
  const recipient = message.recipient ?? {};
  const chatType = cleanString(recipient.chat_type);
  const direct = chatType === 'dialog';
  const userId = direct ? senderId : (toId(recipient.user_id) ?? senderId);
  const chatId = toId(recipient.chat_id);
  if (direct ? userId == null : chatId == null) return null;
  const conversationId = direct ? `user:${userId}` : `chat:${chatId}`;
  const addressed = direct ? true : isMaxBotMentioned(message, { botId, botUsername });
  const content = direct ? text : stripUsernameMention(text, botUsername);
  if (!content) return null;
  const replyTarget = Object.freeze(direct
    ? { userId }
    : { chatId, chatType: chatType === 'channel' ? 'channel' : 'chat' });
  return Object.freeze({
    messageId: mid,
    providerMessageId: mid,
    conversationId,
    kind: direct ? 'direct' : 'group',
    senderId: String(senderId),
    senderName: senderDisplayName(sender),
    content,
    addressed,
    replyTarget,
    connectionTestTarget: replyTarget,
    ...(receivedAt(message.timestamp ?? update.timestamp)
      ? { receivedAt: receivedAt(message.timestamp ?? update.timestamp) }
      : {}),
  });
}

export class MaxApi {
  #accessToken;
  #baseUrl;
  #fetch;
  #timeoutMs;

  constructor({ accessToken, baseUrl = MAX_API_BASE_URL, fetchImpl = maxFetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const token = cleanString(accessToken);
    if (!token) throw new TypeError('Max access token is required');
    if (typeof fetchImpl !== 'function') throw new TypeError('Max API requires a fetch implementation');
    this.#accessToken = token;
    this.#baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.#fetch = fetchImpl;
    this.#timeoutMs = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  }

  async #request(path, { method = 'GET', query, body, signal, timeoutMs = this.#timeoutMs } = {}) {
    const url = new URL(path, `${this.#baseUrl}/`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value == null) continue;
      url.searchParams.set(key, String(value));
    }
    const headers = { Authorization: this.#accessToken };
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', forwardAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(new Error('Max API request timed out')), timeoutMs);
    timer.unref?.();
    try {
      const response = await this.#fetch(url, { method, headers, body: payload, signal: controller.signal });
      const raw = await response.text();
      let data = null;
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch {
          throw new MaxApiError(`Max API returned invalid JSON (HTTP ${response.status})`, {
            status: response.status,
          });
        }
      }
      if (data && data.success === false) {
        throw new MaxApiError(
          cleanString(data.message) ?? `Max API rejected the request (${data.code ?? 'unknown'})`,
          { code: cleanString(data.code), status: response.status },
        );
      }
      if (!response.ok) {
        throw new MaxApiError(
          cleanString(data?.message) ?? `Max API request failed (HTTP ${response.status})`,
          { code: cleanString(data?.code), status: response.status },
        );
      }
      return data;
    } catch (error) {
      if (error?.name === 'AbortError' && signal?.aborted) throw error;
      if (error instanceof MaxApiError) throw error;
      throw new MaxApiError(`Max API request failed: ${error?.message ?? 'network error'}`, {
        code: 'network-error',
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }

  async getMe(signal) {
    return this.#request('/me', { signal });
  }

  async getUpdates({ marker = null, timeout = POLL_HOLD_SECONDS, limit = 100, types, signal } = {}) {
    const data = await this.#request('/updates', {
      query: {
        marker: Number.isSafeInteger(marker) && marker >= 0 ? marker : null,
        timeout: Number.isSafeInteger(timeout) ? Math.max(0, Math.min(90, timeout)) : POLL_HOLD_SECONDS,
        limit: Number.isSafeInteger(limit) ? Math.max(1, Math.min(1000, limit)) : 100,
        types: Array.isArray(types) ? types.join(',') : types,
      },
      signal,
      timeoutMs: POLL_TIMEOUT_MS,
    });
    return {
      updates: Array.isArray(data?.updates) ? data.updates : [],
      marker: Number.isSafeInteger(data?.marker) ? data.marker : null,
    };
  }

  async sendMessage({ chatId, userId, text, attachments, format, notify, replyTo, signal } = {}) {
    const content = cleanString(text);
    if (!content) throw new TypeError('Max message text is required');
    const target = normalizeMaxTarget({ chatId, userId });
    const body = { text: content };
    if (Array.isArray(attachments) && attachments.length > 0) body.attachments = attachments;
    if (format === 'markdown' || format === 'html') body.format = format;
    if (notify === false) body.notify = false;
    if (replyTo != null) {
      const mid = cleanString(replyTo);
      if (mid) body.link = { type: 'reply', mid };
    }
    const data = await this.#request('/messages', {
      method: 'POST',
      query: { chat_id: target.chatId ?? null, user_id: target.userId ?? null },
      body,
      signal,
    });
    return data?.message ?? null;
  }

  async editMessage({ messageId, text, format, signal } = {}) {
    const mid = cleanString(messageId);
    const content = cleanString(text);
    if (!mid) throw new TypeError('Max message id is required');
    if (!content) throw new TypeError('Max message text is required');
    const body = { text: content };
    if (format === 'markdown' || format === 'html') body.format = format;
    await this.#request('/messages', { method: 'PUT', query: { message_id: mid }, body, signal });
    return { sent: true };
  }

  async deleteMessage({ messageId, signal } = {}) {
    const mid = cleanString(messageId);
    if (!mid) throw new TypeError('Max message id is required');
    await this.#request('/messages', { method: 'DELETE', query: { message_id: mid }, signal });
    return { sent: true };
  }

  async answerCallback({ callbackId, message, notification, signal } = {}) {
    const id = cleanString(callbackId);
    if (!id) throw new TypeError('Max callback id is required');
    const body = {};
    if (message && typeof message === 'object') body.message = message;
    if (cleanString(notification)) body.notification = cleanString(notification);
    await this.#request('/answers', { method: 'POST', query: { callback_id: id }, body, signal });
    return { sent: true };
  }

  async sendAction({ chatId, action, signal } = {}) {
    const id = toId(chatId);
    if (id == null) throw new TypeError('Max chat id is required');
    const value = cleanString(action);
    if (!value) throw new TypeError('Max sender action is required');
    await this.#request(`/chats/${id}/actions`, { method: 'POST', body: { action: value }, signal });
    return { sent: true };
  }

  async setCommands({ commands, signal } = {}) {
    const list = Array.isArray(commands)
      ? commands
        .map((command) => ({
          name: cleanString(command?.name),
          description: cleanString(command?.description),
        }))
        .filter((command) => command.name && command.description)
        .slice(0, 32)
      : [];
    await this.#request('/me/commands', { method: 'PATCH', body: { commands: list }, signal });
    return { sent: true };
  }
}

export async function inspectMaxCredential(token, { fetchImpl = maxFetch, baseUrl } = {}) {
  const api = new MaxApi({ accessToken: token, fetchImpl, baseUrl });
  let me;
  try {
    me = await api.getMe();
  } catch (error) {
    // A rejected token is the one failure a user can fix from this form, so it
    // gets its own sentence instead of MAX's machine-facing error text.
    if (error?.status === 401 || error?.status === 403) {
      throw new Error(t('MAX Access Token 无效，请重新填写。'));
    }
    throw error;
  }
  const platformId = toId(me?.user_id);
  const name = cleanString(me?.name) ?? cleanString(me?.first_name);
  if (platformId == null || !name) throw new Error('MAX returned an invalid bot identity');
  return {
    platformId: String(platformId),
    name,
    username: cleanString(me?.username),
  };
}