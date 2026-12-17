import { MaxLogoGlyph } from '../../channel-logos.js';
import { createTokenChannelSettings } from '../shared/token-channel.js';
import {
  MAX_ENDPOINTS,
  maxClientApi,
} from './api.js';
import { installMaxStyles } from './styles.js';

const channel = createTokenChannelSettings({
  channel: 'Max',
  endpoints: MAX_ENDPOINTS,
  api: maxClientApi,
  LogoGlyph: MaxLogoGlyph,
  installStyles: installMaxStyles,
  pageClass: 'maxc-page',
  avatarClass: 'maxc-avatar',
  connectionLabel: '长轮询连接',
  tokenPlaceholder: '填写 MAX 业务后台的 Access Token',
  emptyTitle: '接入 MAX 机器人',
  emptyDescription: '先在 business.max.ru 创建聊天机器人并取得 Access Token，再在这里完成接入。',
  platformLabel: 'MAX 业务后台',
});

export const MaxSettingsTab = channel.SettingsTab;
export const MaxAccountCard = channel.AccountCard;
