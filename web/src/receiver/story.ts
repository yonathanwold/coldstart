/** Says what is happening, in one heading and a short paragraph. */

import { CUES, SETTLED } from '../map/camera';
import type { Known } from '../map/plot';
import { distance } from '../map/view';
import { capital, compass, count, length, list, pace, satellites } from '../format';
import { STILL, type History, last, speed } from './history';
import { reason } from './log';

export type Stage =
  | 'search' | 'signals' | 'time' | 'orbits' | 'placed' | 'clock' | 'zoom' | 'settled'
  | 'odd' | 'jammed' | 'fake' | 'lost' | 'nothing' | 'stuck' | 'failed';

export function stageAt(time: number, history: History): Stage {
  if (time < 0) return 'search';
  const verdict = history.report(time)?.verdict;
  if (verdict === 'fake' || verdict === 'jammed') return verdict;
  if (history.searched && history.found.length === 0 && history.tracks.length === 0) return 'nothing';
  const fix = history.firstFix;
  if (fix && time >= fix.time) {
    const since = time - fix.time;
    if (since < CUES.circles[1] - 0.6) return 'placed';
    if (since < CUES.clock[1] + 0.4) return 'clock';
    if (since < SETTLED) return 'zoom';
    if (!history.fix(0, time) && time < history.time - 0.5) return 'lost';
    return verdict === 'odd' ? 'odd' : 'settled';
  }
  if (history.done && !fix && time >= history.time - 0.05) return 'stuck';
  if (!history.clock || time < history.clock.time) return 'signals';
  // The parts that matter start with subframe 1.
  const useful = history.tracks.flatMap((t) => t.words).find((w) => w.subframe === 1 && w.index === 0);
  return useful && time >= useful.start ? 'orbits' : 'time';
}

interface Text {
  heading: string;
  body: string;
}

export function textFor(stage: Stage, time: number, history: History, known: Known | null): Text {
  const fix = history.firstFix?.value;
  const report = history.report(time);
  switch (stage) {
    case 'search':
      return {
        heading: 'Listening for satellites',
        body: 'Each satellite repeats its own code, a thousand times a second. The receiver slides all 32 codes along the recording and looks for one that fits. The rest is noise.',
      };
    case 'signals': {
      const n = history.found.length;
      return {
        heading: `${capital(count(n))} satellites, out of the noise`,
        body: `${n === 1 ? 'Number' : 'Numbers'} ${list(history.found)}. With the right code lined up, a message appears: high for a one, low for a zero, fifty times a second.`,
      };
    }
    case 'time':
      return {
        heading: 'First, the time',
        body: 'Every six seconds each satellite says what time it is. The date comes later, in a different part of the message.',
      };
    case 'orbits':
      return {
        heading: 'Next, the orbits',
        body: 'Each satellite sends its clock error and its own orbit. That takes 18 seconds at this speed, and there is no position without it.',
      };
    case 'placed':
      return {
        heading: `${capital(count(fix!.satellites.length))} satellites, placed`,
        body: 'Now it can work out where each satellite was, and when the signal left it. The delay gives the distance.',
      };
    case 'clock':
      return {
        heading: 'One clock is wrong',
        body: `Each circle is everywhere at the right distance from one satellite. They miss each other because this receiver’s clock is ${(Math.abs(fix!.clock) / 299_792.458).toFixed(1)} milliseconds out. One correction makes them all cross.`,
      };
    case 'zoom':
      return { heading: 'And there it is', body: 'Every circle crosses at one point.' };
    case 'settled':
      return settled(time, history, known);
    case 'odd':
      return {
        heading: 'Something is off',
        body: `${capital(reason(report!))}. That can be a reflection or ordinary interference, so the receiver keeps watching before it accuses anyone.`,
      };
    case 'jammed':
      return {
        heading: 'Drowned out',
        body: `${report!.noise > 3 ? `The noise has risen ${Math.round(report!.noise)} decibels against the satellites` : 'The noise is dying down again'}. The satellites are still up there, but ${history.fix(0, time) ? 'they are getting hard to hear' : 'nothing they say gets through'}.`,
      };
    case 'fake':
      return fake(time, history);
    case 'lost':
      return {
        heading: 'Position lost',
        body: 'Fewer than four satellites can be heard. The receiver keeps searching, and picks up again as soon as they come back.',
      };
    case 'nothing':
      return {
        heading: 'No satellites found',
        body: 'Check the sample format, sample rate and center frequency. If they are right, the antenna may not have had a clear view of the sky.',
      };
    case 'failed':
    case 'stuck': {
      const ready = history.tracks.filter((t) => t.orbit && t.copy === 0).length;
      return {
        heading: 'Not enough for a position',
        body: ready < 4 && history.time < 36
          ? `The recording is ${Math.round(history.time)} seconds long. It takes up to 36 seconds to hear a whole orbit.`
          : `A position needs four satellites with complete orbits, and this recording gave ${count(ready)}.`,
      };
    }
  }
}

function settled(time: number, history: History, known: Known | null): Text {
  const fix = (history.fix(0, time) ?? last(history.fixes[0], time) ?? history.firstFix)!.value;
  const mean = history.position(0, time)!;
  if (known) {
    return {
      heading: 'In the right place',
      body: `This antenna’s real position is known. Coldstart lands ${length(distance(mean, known.reference))} from it, using nothing but the raw radio.`,
    };
  }
  const n = capital(count(fix.satellites.length));
  const truth = last(history.truth, time)?.value;
  const check = truth ? ` It’s ${length(Math.max(1, distance(mean, truth)))} from where this made-up receiver really was.` : '';
  if (speed(fix) > STILL) {
    const [east, north] = fix.motion!;
    return {
      heading: `Going ${compass(east, north)} at ${pace(speed(fix))}`,
      body: `${n} satellites agree. The speed comes from the pitch of their signals, which rises for the ones ahead and falls for the ones behind.${check}`,
    };
  }
  return { heading: 'Found it', body: `${n} satellites agree, and the antenna isn’t moving.${check}` };
}

function fake(time: number, history: History): Text {
  const { twins, bent, wobble, fake } = history.report(time)!;
  const [a, b] = [history.fix(0, time), history.fix(1, time)];
  if (a && b) {
    const apart = length(distance(a.value, b.value));
    return {
      heading: 'Two places at once',
      body: fake === null
        ? `The same satellites are arriving twice, and the two sets give positions ${apart} apart. One of them is made up. Neither is clearly louder, so the receiver can’t say which.`
        : `The same satellites are arriving twice, and the two sets give positions ${apart} apart. The louder set gets the blame, because a fake has to be louder to be heard over the real thing.`,
    };
  }
  if (twins.length > 0) {
    return {
      heading: 'Somebody is faking this',
      body: `${capital(satellites(twins))} ${twins.length === 1 ? 'is' : 'are'} being heard twice, and there is only one of each. Now the receiver follows both copies, to see where each set leads.`,
    };
  }
  if (wobble > 3.5) {
    return {
      heading: 'Somebody is faking this',
      body: 'Every satellite got stronger at the same moment, and now they all wobble together. Real satellites can’t, because each one keeps its own time. These come from a single transmitter.',
    };
  }
  return {
    heading: 'Somebody is faking this',
    body: `Another signal is hiding on top of ${bent.length > 0 ? satellites(bent) : 'the real ones'}. The receiver is looking for the originals underneath.`,
  };
}
