import { MaxConfigStore } from '../../../../src/channels/max/config-store.mjs';
import { MaxController } from '../../../../src/channels/max/controller.mjs';
import { MaxHarnessClient } from '../../../../src/channels/max/harness-client.mjs';
import { MaxRuntime } from '../../../../src/channels/max/runtime.mjs';
import { MaxStateStore } from '../../../../src/channels/max/state-store.mjs';
import { createTokenProductionController } from '../shared/production.mjs';

export function createProductionController(ctx, config = {}, internals = {}) {
  return createTokenProductionController(ctx, config, internals, {
    channel: 'max',
    ConfigStore: MaxConfigStore,
    StateStore: MaxStateStore,
    HarnessClient: MaxHarnessClient,
    Controller: MaxController,
    Runtime: MaxRuntime,
  });
}
