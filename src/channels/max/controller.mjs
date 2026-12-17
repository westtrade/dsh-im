import { TokenBotController } from '../shared/token-bot-controller.mjs';
import { deriveMaxBotIdentity, maskMaxBotId } from './config-store.mjs';
import { inspectMaxCredential } from './max-api.mjs';
import { MAX_DESCRIPTOR } from './max-bridge.mjs';

export class MaxController extends TokenBotController {
  constructor(options) {
    super({
      ...options,
      descriptor: MAX_DESCRIPTOR,
      inspectToken: options.inspectToken ?? inspectMaxCredential,
      deriveIdentity: deriveMaxBotIdentity,
      maskPlatformId: maskMaxBotId,
    });
  }
}
