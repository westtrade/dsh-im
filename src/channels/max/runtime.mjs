import { createConnectionDiagnostics, atConnectionStage } from '../shared/connection-error.mjs';
import { sendRememberedConnectionTest } from '../shared/connection-test.mjs';
import { SHARED_COMMAND_CATALOG, commandsForChannel } from '../shared/command-catalog.mjs';
import { t } from '../shared/i18n.mjs';
import { MaxApi, normalizeMaxUpdate } from './max-api.mjs';
import { createMaxBridgeStatus, MaxHarnessBridge } from './max-bridge.mjs';

const POLL_HOLD_SECONDS = 25;
const POLL_LIMIT = 100;
const INITIAL_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const UPDATE_TYPES = Object.freeze(['message_created', 'bot_started', 'message_callback']);

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

class MaxBotClient {
  #api;
  #signal;
  constructor(api, signal) {
    this.#api = api;
    this.#signal = signal;
  }

  sendText(target, text) {
    return this.#api.sendMessage({
      chatId: target?.chatId,
      userId: target?.userId,
      text,
      signal: this.#signal,
    });
  }

  // The bridge calls sendDelivery for answers whose markdown must survive; MAX
  // formats text server-side, so the format flag travels with the message.
  sendDelivery(target, block) {
    return this.#api.sendMessage({
      chatId: target?.chatId,
      userId: target?.userId,
      text: block?.text,
      format: block?.format === 'markdown' ? 'markdown' : undefined,
      signal: this.#signal,
    });
  }

  sendTyping(target) {
    if (target?.chatId == null) return Promise.resolve();
    return this.#api.sendAction({ chatId: target.chatId, action: 'typing_on', signal: this.#signal })
      .catch(() => undefined);
  }
}

export function createMaxRuntimeStatus() {
  return {
    startedAt: null,
    ready: false,
    connectionState: 'idle',
    harnessReachable: false,
    lastCheckedAt: null,
    lastConnectedAt: null,
    lastError: null,
    ...createMaxBridgeStatus(),
  };
}

export function maxCommandMenu(catalog = SHARED_COMMAND_CATALOG) {
  return Object.freeze(commandsForChannel('max', catalog)
    .filter((item) => item.menuVisible !== false)
    .map((item) => Object.freeze({
      name: item.name,
      description: String(t(item.description)).replace(/[\r\n]+/g, ' ').slice(0, 128),
    }))
    .slice(0, 32));
}

export class MaxRuntime {
  #config;
  #token;
  #harness;
  #state;
  #contextEnhancement;
  #accessPolicy;
  #logger;
  #diagnostics;
  #replyTimeoutMs;
  #createApi;
  #createBridge;
  #commandCatalog;
  #primeOnFirstStart;
  #status = createMaxRuntimeStatus();
  #api;
  #bridge;
  #abortController;
  #polling;
  #stopped = true;
  #marker = null;

  constructor({
    config,
    token,
    harness,
    state,
    contextEnhancement,
    accessPolicy,
    logger = console,
    replyTimeoutMs = 600_000,
    createApi = (options) => new MaxApi(options),
    createBridge = (options) => new MaxHarnessBridge(options),
    commandCatalog = SHARED_COMMAND_CATALOG,
    primeOnFirstStart = true,
  }) {
    if (!config || !token || !harness || !state) {
      throw new TypeError('MaxRuntime requires config, token, Harness, and state');
    }
    this.#config = config;
    this.#token = token;
    this.#harness = harness;
    this.#state = state;
    this.#contextEnhancement = contextEnhancement;
    this.#accessPolicy = accessPolicy;
    this.#logger = logger;
    this.#diagnostics = createConnectionDiagnostics({ channel: 'max', logger });
    this.#replyTimeoutMs = replyTimeoutMs;
    this.#createApi = createApi;
    this.#createBridge = createBridge;
    this.#commandCatalog = commandCatalog;
    this.#primeOnFirstStart = primeOnFirstStart;
    const cursor = state.cursor();
    this.#marker = Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
  }

  get status() {
    return structuredClone(this.#status);
  }

  async sendConnectionTest(text) {
    if (!this.#status.ready || !this.#api) {
      const error = new Error('MAX bot is not connected');
      error.code = 'test-target-unavailable';
      throw error;
    }
    await sendRememberedConnectionTest({
      state: this.#state,
      text,
      channelLabel: 'Max',
      send: (target, value) => this.#api.sendMessage({
        chatId: target?.chatId,
        userId: target?.userId,
        text: value,
      }),
    });
  }

  async sendProactiveText(target, text, options = {}) {
    if (!this.#status.ready || !this.#api) {
      const error = new Error('MAX bot is not connected');
      error.code = 'bot-not-connected';
      throw error;
    }
    const route = target?.route;
    const chatId = route?.chatId != null ? String(route.chatId) : null;
    const userId = chatId == null && route?.userId != null ? String(route.userId) : null;
    if (chatId == null && userId == null) {
      const error = new TypeError('Invalid MAX proactive delivery target');
      error.code = 'invalid-target';
      throw error;
    }
    await this.#api.sendMessage({ chatId, userId, text, signal: options.signal });
    return { sent: true };
  }

  async start() {
    if (this.#status.ready) return this.status;
    await this.stop();
    this.#stopped = false;
    this.#status.startedAt = new Date().toISOString();
    this.#status.connectionState = 'connecting';
    this.#abortController = new AbortController();
    try {
      await atConnectionStage('harness.check', () => this.#harness.ensureRunning());
      this.#status.harnessReachable = true;
      const signal = this.#abortController.signal;
      this.#api = this.#createApi({ accessToken: this.#token, signal });
      const me = await this.#api.getMe(signal);
      const platformId = me?.user_id != null ? String(me.user_id) : null;
      if (!platformId) throw new Error('MAX returned an invalid bot identity');
      if (this.#config.platformId && String(this.#config.platformId) !== platformId) {
        const error = new Error('MAX access token belongs to a different bot');
        error.code = 'max-identity-mismatch';
        throw error;
      }
      if (this.#marker == null && this.#primeOnFirstStart) {
        await this.#prime(signal);
      }
      const client = new MaxBotClient(this.#api, signal);
      this.#bridge = this.#createBridge({
        bot: client,
        harness: this.#harness,
        state: this.#state,
        contextEnhancement: this.#contextEnhancement,
        accessPolicy: this.#accessPolicy,
        status: this.#status,
        logger: this.#logger,
        replyTimeoutMs: this.#replyTimeoutMs,
        signal,
      });
      this.#status.ready = true;
      this.#status.connectionState = 'connected';
      this.#status.lastConnectedAt = Date.now();
      this.#polling = this.#run();
      this.#refreshCommandMenu().catch(() => undefined);
      return this.status;
    } catch (error) {
      this.#status.ready = false;
      this.#status.connectionState = 'failed';
      this.#status.error = this.#diagnostics.report(error, {
        operation: 'connection.restore',
        reuse: true,
        botId: this.#config?.botId,
        automatic: true,
      }).publicError;
      this.#status.lastError = this.#status.error.message;
      await this.stop();
      throw error;
    }
  }

  async stop() {
    this.#stopped = true;
    this.#abortController?.abort();
    await this.#polling?.catch(() => {});
    this.#polling = null;
    this.#bridge = null;
    this.#api = null;
    this.#status.ready = false;
  }

  async refreshCommandMenu() {
    return this.#refreshCommandMenu();
  }

  async #refreshCommandMenu() {
    if (!this.#api || !this.#status.ready) return false;
    const commands = maxCommandMenu(this.#commandCatalog);
    if (commands.length === 0) return false;
    await this.#api.setCommands({ commands, signal: this.#abortController?.signal });
    return true;
  }

  async #prime(signal) {
    const { marker } = await this.#api.getUpdates({ timeout: 0, limit: 1000, types: UPDATE_TYPES, signal });
    if (marker != null) await this.#commitMarker(marker);
    this.#logger.info?.('[dsh-im:max] skipped updates received before the first connection', { marker });
  }

  async #commitMarker(marker) {
    if (!Number.isSafeInteger(marker) || marker < 0) return;
    this.#marker = marker;
    try {
      await this.#state.setCursor(marker);
    } catch (error) {
      this.#logger.warn?.('[dsh-im:max] update marker could not be persisted', { message: error?.message });
    }
  }

  async #run() {
    this.#stopped = false;
    let backoff = INITIAL_BACKOFF_MS;
    while (!this.#stopped && !this.#abortController?.signal.aborted) {
      try {
        await this.#poll();
        backoff = INITIAL_BACKOFF_MS;
      } catch (error) {
        if (this.#stopped || error?.name === 'AbortError') break;
        this.#status.error = this.#diagnostics.report(error, {
          operation: 'connection.monitor',
          botId: this.#config?.botId,
          automatic: true,
        }).publicError;
        this.#status.lastError = this.#status.error.message;
        await sleep(backoff, this.#abortController?.signal);
        backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
      }
    }
  }

  async #poll() {
    const signal = this.#abortController?.signal;
    if (!this.#api || !this.#bridge || this.#stopped) return;
    const { updates, marker } = await this.#api.getUpdates({
      marker: this.#marker,
      timeout: POLL_HOLD_SECONDS,
      limit: POLL_LIMIT,
      types: UPDATE_TYPES,
      signal,
    });
    for (const update of updates) {
      if (this.#stopped) return;
      if (update?.update_type === 'message_callback') {
        await this.#answerCallback(update);
        continue;
      }
      const message = normalizeMaxUpdate(update, {
        botId: this.#config.platformId,
        botUsername: this.#config.username,
      });
      if (!message) continue;
      if (this.#state.hasSeen(message.messageId)) continue;
      await this.#bridge.accept(message);
      await this.#state.markSeen(message.messageId);
    }
    if (marker != null) await this.#commitMarker(marker);
    this.#status.lastCheckedAt = Date.now();
    this.#status.lastError = null;
    this.#status.error = null;
    this.#diagnostics.clear();
  }

  // No MAX interaction card is sent by this channel, so a callback can only be
  // stale; acknowledging it stops the client spinner.
  async #answerCallback(update) {
    const callbackId = update?.callback?.callback_id;
    if (!callbackId) return;
    await this.#api.answerCallback({
      callbackId,
      notification: '',
      signal: this.#abortController?.signal,
    }).catch(() => undefined);
  }
}

export { UPDATE_TYPES };