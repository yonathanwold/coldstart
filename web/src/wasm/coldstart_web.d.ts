/* tslint:disable */
/* eslint-disable */

export class Engine {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Makes the next `seconds` of a scenario and does the same.
     */
    make(seconds: number, watcher: any): string;
    /**
     * A receiver for a recording in one of the known formats.
     */
    constructor(format: string, rate: number, intermediate: number);
    /**
     * Processes some of the recording and returns what happened, as JSON.
     */
    push(bytes: Uint8Array | number[], watcher: any): string;
    /**
     * The signal each millisecond since the last call, as I and Q in turn.
     */
    signal(prn: number, copy: number): Float32Array;
    /**
     * A receiver for a recording that it makes up as it goes. `scenario` is
     * JSON. The receiver is told nothing about it.
     */
    static simulate(scenario: string): Engine;
    /**
     * Power across the band since the last call: 256 values in dB, from the
     * lowest frequency to the highest, for each tenth of a second.
     */
    spectra(): Float32Array;
    /**
     * When tracking began, strength in dB-Hz, carrier offset in hertz, how
     * well the carrier is locked, and which position the signal is part of
     * (-1 for neither).
     */
    state(prn: number, copy: number): Float64Array;
    /**
     * The signals being followed now: satellite number and copy, in turn.
     */
    tracked(): Uint8Array;
    /**
     * Where a made-up recording really was at some moment: latitude and
     * longitude in degrees, and height. Empty for a real one.
     */
    truth(time: number): Float64Array;
    /**
     * Width in hertz of the spectra.
     */
    readonly band: number;
    /**
     * Seconds of recording processed so far.
     */
    readonly time: number;
}

/**
 * Which satellites are above a place at some moment: number, and azimuth and
 * height above the horizon in radians, in turn.
 */
export function satellites_above(latitude: number, longitude: number, unix: number): Float64Array;

/**
 * Turns a week number and time of week into milliseconds since 1970.
 */
export function unix_milliseconds(week: number, seconds_of_week: number, now: number): number;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_engine_free: (a: number, b: number) => void;
    readonly engine_band: (a: number) => number;
    readonly engine_make: (a: number, b: number, c: any) => [number, number];
    readonly engine_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly engine_push: (a: number, b: number, c: number, d: any) => [number, number];
    readonly engine_signal: (a: number, b: number, c: number) => [number, number];
    readonly engine_simulate: (a: number, b: number) => [number, number, number];
    readonly engine_spectra: (a: number) => [number, number];
    readonly engine_state: (a: number, b: number, c: number) => [number, number];
    readonly engine_time: (a: number) => number;
    readonly engine_tracked: (a: number) => [number, number];
    readonly engine_truth: (a: number, b: number) => [number, number];
    readonly satellites_above: (a: number, b: number, c: number) => [number, number];
    readonly unix_milliseconds: (a: number, b: number, c: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
