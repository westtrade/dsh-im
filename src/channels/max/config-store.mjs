import {
  deriveTokenBotIdentity,
  maskPlatformId,
  TokenBotConfigStore,
} from '../shared/token-config-store.mjs';
import { t } from '../shared/i18n.mjs';

const IDENTITY_OPTIONS = Object.freeze({
  botPrefix: 'max',
  tokenRefPrefix: 'DSH_MAX_BOT_TOKEN',
});

export function deriveMaxBotIdentity(platformId) {
  return deriveTokenBotIdentity(platformId, IDENTITY_OPTIONS);
}

export function maskMaxBotId(platformId) {
  return maskPlatformId(platformId, t('Max机器人'));
}

export class MaxConfigStore extends TokenBotConfigStore {
  constructor(path) {
    super(path, {
      channel: 'Max',
      ...IDENTITY_OPTIONS,
    });
  }
}
