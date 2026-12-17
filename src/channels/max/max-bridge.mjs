import { TextHarnessBridge, createTextBridgeStatus } from '../shared/text-harness-bridge.mjs';

export const MAX_DESCRIPTOR = Object.freeze({
  key: 'max',
  label: 'Max',
  connectionLabel: '长轮询连接',
});

export class MaxHarnessBridge extends TextHarnessBridge {
  constructor(options) {
    super({ ...options, descriptor: MAX_DESCRIPTOR });
  }
}

export { createTextBridgeStatus as createMaxBridgeStatus };
