/** Small made-up histories for the tests to look at. */

import { History } from '../src/receiver/history';
import type { ChannelUpdate, Fix, Message, Place, Report } from '../src/receiver/messages';
import { initSync } from '../src/wasm/coldstart_web.js';
import receiver from '../src/wasm/coldstart_web_bg.wasm?inline';

// The calendar is in the receiver.
initSync({ module: Uint8Array.from(atob(receiver.slice(receiver.indexOf(',') + 1)), (c) => c.charCodeAt(0)) });

export const ROOF = { latitude: 41.27483, longitude: 1.9877, height: 77 };

export const fix = (timeOfWeek: number, place: Partial<Place> = {}, motion: Fix['motion'] = [0, 0, 0, 0]): Fix => ({
  ...ROOF, ...place, timeOfWeek, clock: -780_000, disagreement: 1.6, horizontalDilution: 1, verticalDilution: 1.5, motion,
  satellites: [1, 11, 17, 20].map((prn) => ({ prn, position: [0, 0, 0], azimuth: 0, elevation: 1, range: 2.1e7, residual: 0 })),
});

export const report = (changes: Partial<Report> = {}): Report => ({
  verdict: 'clear', twins: [], bent: [], noise: 0, louder: 0, leap: 0, wobble: 0, fake: null, ...changes,
});

export const channel = (prn: number, changes: Partial<ChannelUpdate> = {}): ChannelUpdate => ({
  prn, copy: 0, began: 0, strength: 45, carrier: 1000, lock: 1, story: 0, signal: new Float32Array(200), ...changes,
});

export function add(history: History, time: number, messages: Message[], channels: ChannelUpdate[] = [], truth: Place | null = null) {
  history.add({ kind: 'progress', time, messages, channels, spectra: new Float32Array(0), truth });
}

/** Two satellites found and the time read, 2.2 seconds in. */
export function started() {
  const history = new History();
  add(history, 2.2, [
    { kind: 'searched', found: [1, 11] },
    { kind: 'clock', time: 2.2, prn: 1, copy: 0, secondsOfWeek: 368_601, inverted: true, corrected: false },
  ], [channel(1), channel(11)]);
  return history;
}

/** A position ten times a second from 20 s to 60 s, with a second one from 40 s that gets the blame. */
export function faked() {
  const history = started();
  add(history, 20, [
    { kind: 'word', time: 20, prn: 1, copy: 0, subframe: 1, index: 2, data: 710 << 14, period: 2000 },
  ]);
  for (let tenth = 200; tenth <= 600; tenth++) {
    const time = tenth / 10;
    const messages: Message[] = [{ kind: 'fix', time, story: 0, fix: fix(368_600 + time) }];
    if (time >= 40) messages.push({ kind: 'fix', time, story: 1, fix: fix(368_600 + time, { latitude: ROOF.latitude + 0.1 }) });
    messages.push({ kind: 'checked', time, ...report(time >= 40 ? { verdict: 'fake', twins: [1, 11], fake: 1 } : {}) });
    add(history, time, messages);
  }
  history.done = true;
  return history;
}
