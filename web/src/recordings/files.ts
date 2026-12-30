/** Reading recordings from files. */

import type { Format } from '../receiver/messages';

/** Turns base64 back into bytes, a few million at a time. */
export function unpack(text: string): Blob {
  const parts: BlobPart[] = [];
  const size = 1 << 22;
  for (let from = 0; from < text.length; from += size) {
    const part = atob(text.slice(from, from + size));
    const bytes = new Uint8Array(part.length);
    for (let i = 0; i < part.length; i++) bytes[i] = part.charCodeAt(i);
    parts.push(bytes);
  }
  return new Blob(parts);
}

/** Guesses how a file was recorded from its name. */
export function guess(name: string): { format: Format; rate: number } {
  const lower = name.toLowerCase();
  const format: Format = /\.(cu8|rtl)$|uint8/.test(lower) ? 'uint8'
    : /\.(cs8|s8)$|int8/.test(lower) ? 'int8'
    : /\.(cf32|fc32|cfile|f32)$|float/.test(lower) ? 'float32'
    : 'int16';
  // Names often carry the rate, as in "roof_4Msps.dat" or "gps-2.6M.bin".
  const rate = /(\d+(?:\.\d+)?)\s*m(?:sps|hz|s)?(?![a-z])/.exec(lower);
  return { format, rate: rate ? Number(rate[1]) * 1e6 : format === 'uint8' ? 2_048_000 : 4_000_000 };
}
