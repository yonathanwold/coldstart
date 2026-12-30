/// <reference types="node" />

import { openSync, readSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Message } from '../src/receiver/messages';
import { Engine } from '../src/wasm/coldstart_web.js';
import './made';

/** Bytes in a second of the recordings that come with the app. */
const SECOND = 1_024_000;

/** When the compiled receiver first says that Norway is faked. */
function caught(block: number, seconds: number) {
  const engine = new Engine('packed2', 2_048_000, 0);
  const file = openSync(new URL('../public/andoya.iq', import.meta.url), 'r');
  const bytes = new Uint8Array(block);
  for (let at = 0; at < seconds * SECOND; at += block) {
    readSync(file, bytes, 0, block, at);
    const messages = JSON.parse(engine.push(bytes, { searched() {} })) as Message[];
    const alarm = messages.find((m) => m.kind === 'checked' && m.verdict === 'fake');
    if (alarm?.kind === 'checked') return alarm.time;
  }
  return null;
}

it('catches the attack in Norway, however the recording arrives', { timeout: 120_000 }, () => {
  // The transmitter comes on after 34 seconds.
  const time = caught(102_400, 40);
  expect(time).toBeGreaterThan(34);
  expect(time).toBeLessThan(38);
  expect(caught(131_072, 40)).toBe(time);
});
