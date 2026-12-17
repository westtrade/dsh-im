import { TOKEN_BOT_ENDPOINTS, createTokenChannelApi } from '../shared/token-api.js';

export const MAX_RPC_CHANNEL = '/max';
export const MAX_ENDPOINTS = TOKEN_BOT_ENDPOINTS;

const api = createTokenChannelApi('Max', '长轮询连接');

export const unwrapRpcResult = api.unwrapRpcResult;
export const normalizeSnapshot = api.normalizeSnapshot;
export const presentError = api.presentError;
export { api as maxClientApi };
