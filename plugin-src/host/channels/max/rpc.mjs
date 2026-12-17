import {
  TOKEN_BOT_ENDPOINTS,
  createTokenBotRpcHandler,
  installTokenBotRpc,
} from '../shared/rpc.mjs';

export const MAX_RPC_CHANNEL = '/max';
export const MAX_ENDPOINTS = TOKEN_BOT_ENDPOINTS;
export const MAX_RPC_ENDPOINTS = Object.freeze(Object.values(MAX_ENDPOINTS));

export function createMaxRpcHandler(controller) {
  return createTokenBotRpcHandler(controller, { channel: 'Max' });
}

export function installMaxRpc(ctx, controller, authority) {
  return installTokenBotRpc(ctx, controller, {
    channel: 'Max',
    rpcChannel: MAX_RPC_CHANNEL,
    authority,
  });
}
