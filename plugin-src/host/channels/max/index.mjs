import { createProductionController } from './production.mjs';
import { createMaxRpcHandler, installMaxRpc, MAX_RPC_CHANNEL } from './rpc.mjs';
import { installProductionChannel } from '../shared/startup.mjs';

export const name = 'dsh-im-max-host';
export const inject = ['connection', 'credentials', 'typertGateway'];

export async function apply(ctx, config = {}) {
  if (config?.controller) {
    return installMaxRpc(ctx, config.controller, config.rpcAuthority);
  }
  return installProductionChannel(ctx, config, {
    channel: 'max',
    rpcChannel: MAX_RPC_CHANNEL,
    createProduction: () => createProductionController(ctx, config, config.internals ?? {}),
    createHandler: controller => createMaxRpcHandler(controller),
  });
}

export function createMaxHostPlugin(config) {
  return Object.freeze({ name, inject, apply: (ctx) => apply(ctx, config) });
}

export { createProductionController } from './production.mjs';
export {
  MAX_ENDPOINTS,
  MAX_RPC_CHANNEL,
  MAX_RPC_ENDPOINTS,
  createMaxRpcHandler,
  installMaxRpc,
} from './rpc.mjs';
export { MaxController } from '../../../../src/channels/max/controller.mjs';
export { MaxRuntime } from '../../../../src/channels/max/runtime.mjs';
