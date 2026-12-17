import { HarnessClient } from '../shared/harness-client.mjs';

export class MaxHarnessClient extends HarnessClient {
  constructor(options) {
    super({ ...options, rpcIdPrefix: 'max', logPrefix: 'dsh-max' });
  }
}
