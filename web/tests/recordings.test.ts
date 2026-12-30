import { beforeEach, describe, expect, it, vi } from 'vitest';
import { events, gpx, positions } from '../src/recordings/export';
import { guess } from '../src/recordings/files';
import { BUILT_IN, type Item, conclude, decode, encode, valid } from '../src/recordings/library';
import type { Scenario } from '../src/receiver/messages';
import { ROOF, faked, started } from './made';

const recreated = BUILT_IN.flatMap(({ job }) => ('scenario' in job ? [job.scenario] : []));

describe('files', () => {
  it('guesses the format and rate from a name', () => {
    expect(guess('2013_04_04_GNSS_SIGNAL.dat')).toEqual({ format: 'int16', rate: 4e6 });
    expect(guess('roof-2.6Msps.cs8')).toEqual({ format: 'int8', rate: 2.6e6 });
    expect(guess('rtl_1575.cu8')).toEqual({ format: 'uint8', rate: 2.048e6 });
  });
});

describe('sharing', () => {
  it('puts a recording in an address and gets it back', () => {
    expect(recreated).toHaveLength(3);
    for (const scenario of recreated) {
      const address = encode('Café, 3 km', scenario);
      expect(address).toMatch(/^[\w-]+$/);
      expect(decode(address)).toEqual({ title: 'Café, 3 km', scenario });
    }
  });

  it('refuses anything that isn’t one', () => {
    const [good] = recreated as [Scenario];
    const jammer: Scenario['threat'] = { kind: 'jammer', closest: 50, width: 1, power: 30 };
    expect(valid({ ...good, threat: jammer })).toBe(true);
    expect(valid({ ...good, latitude: 95 })).toBe(false);
    expect(valid({ ...good, seconds: 1e9 })).toBe(false);
    expect(valid({ ...good, speed: Number.NaN })).toBe(false);
    expect(valid({ ...good, threat: { ...jammer, power: 900 } })).toBe(false);
    expect(valid({ ...good, threat: { kind: 'other' } })).toBe(false);
    expect(valid(null)).toBe(false);
    for (const text of ['', '%%%', btoa('{}'), btoa('["x", 5]')]) expect(decode(text)).toBeNull();
  });
});

describe('results', () => {
  it('recommends the position that isn’t fake', () => {
    const result = conclude(faked())!;
    expect(result.verdict).toBe('fake');
    expect(result.latitude).toBeCloseTo(ROOF.latitude);
    expect(result.apart).toBeCloseTo(11_120, -2);
    expect(conclude(started())).toBeNull();
  });
});

describe('exports', () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 29) }));
  const item: Item = { ...BUILT_IN[0]!, title: 'Roof <1> & "co"' };

  it('writes one track for each position, with times', () => {
    const text = gpx(item, faked());
    expect(text).toContain('<name>Roof &#60;1&#62; &#38; &#34;co&#34;</name>');
    expect(text.match(/<trk>/g)).toHaveLength(2);
    expect(text.match(/<trkpt /g)).toHaveLength(401 + 201);
    expect(text).toContain('<name>Fake position</name>');
    expect(text).toMatch(/<time>2013-04-04T06:23:\d\d\.\d{3}Z<\/time>/);
  });

  it('writes positions and the log as tables', () => {
    const lines = positions(faked()).trim().split('\r\n');
    expect(lines).toHaveLength(1 + 401 + 201);
    const columns = lines[0]!.split(',').length;
    expect(lines.every((line) => line.split(',').length === columns)).toBe(true);
    expect(lines.at(-1)).toMatch(/,fake,yes$/);
    expect(events(faked())).toContain('"Some signals agree on a second position, 11 km from the first"');
  });
});
