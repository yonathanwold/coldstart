/** Runs the receiver off the main thread, as fast as it will go. */

import init, { Engine } from '../wasm/coldstart_web.js';
import { BITS_PER_SAMPLE, type FromWorker, type Job, type Message, type Samples, type Scenario } from './messages';

/** Seconds of recording handled at a time. */
const STEP = 0.1;

const send = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    await init();
    if ('scenario' in data) make(data.scenario);
    else await read(data.samples);
    send({ kind: 'done' });
  } catch (error) {
    send({ kind: 'failed', reason: error instanceof Error ? error.message : String(error) });
  }
};

const watcher = {
  searched(prn: number, offset: number, grid: Float32Array) {
    const candidate = { prn, offset: Number.isNaN(offset) ? null : offset, grid };
    send({ kind: 'candidate', candidate }, [grid.buffer]);
  },
};

function make(scenario: Scenario) {
  const engine = Engine.simulate(JSON.stringify(scenario));
  send({ kind: 'length', seconds: scenario.seconds, band: engine.band });
  // The receiver needs a little past the end to finish the last step.
  const steps = Math.round(scenario.seconds / STEP) + 1;
  for (let step = 0; step < steps; step++) report(engine, engine.make(STEP, watcher));
}

async function read({ source, format, rate, intermediate }: Samples) {
  const engine = new Engine(format, rate, intermediate);
  const bytesPerSecond = (rate * BITS_PER_SAMPLE[format]) / 8;

  let stream: ReadableStream<Uint8Array>;
  let length: number;
  if (typeof source === 'string') {
    const response = await fetch(source);
    if (!response.ok || !response.body) throw new Error('The recording could not be loaded.');
    stream = response.body;
    length = Number(response.headers.get('content-length'));
  } else {
    stream = source.stream();
    length = source.size;
  }
  send({ kind: 'length', seconds: length / bytesPerSecond, band: engine.band });

  // A multiple of eight bytes never splits a sample, whatever the format.
  const block = new Uint8Array(Math.round((bytesPerSecond * STEP) / 8) * 8);
  let filled = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (let at = 0; at < value.length; ) {
      const part = value.subarray(at, at + block.length - filled);
      block.set(part, filled);
      filled += part.length;
      at += part.length;
      if (filled === block.length) {
        report(engine, engine.push(block, watcher));
        filled = 0;
      }
    }
  }
  report(engine, engine.push(block.subarray(0, filled - (filled % 8)), watcher));
}

/** Passes on everything new since the last time. */
function report(engine: Engine, json: string) {
  const messages = JSON.parse(json) as Message[];
  const tracked = engine.tracked();
  const channels = Array.from({ length: tracked.length / 2 }, (_, i) => {
    const [prn, copy] = [tracked[2 * i]!, tracked[2 * i + 1]!];
    const [began, strength, carrier, lock, story] = engine.state(prn, copy) as unknown as [number, number, number, number, number];
    return { prn, copy, began, strength, carrier, lock, story, signal: engine.signal(prn, copy) };
  });
  const spectra = engine.spectra();
  const [latitude, longitude, height] = engine.truth(engine.time);
  const truth = latitude === undefined ? null : { latitude, longitude: longitude!, height: height! };
  send(
    { kind: 'progress', time: engine.time, messages, channels, spectra, truth },
    [spectra.buffer, ...channels.map((c) => c.signal.buffer)],
  );
}
