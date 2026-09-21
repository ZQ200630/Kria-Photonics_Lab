import { describe, expect, it } from "vitest";
import { paSpectrum, spectrumRelativeDb } from "../utils/paSpectrum";

describe("PA spectrum", () => {
  it("shows weak amplitudes relative to the displayed peak with a finite floor", () => {
    expect(spectrumRelativeDb([10, 1, 0.1, 0])).toEqual([0, -20, -40, -80]);
    expect(spectrumRelativeDb([0, 0])).toEqual([]);
  });
  it("recovers frequency and amplitude of a tone with DC offset", () => {
    const samples = Array.from({ length: 1024 }, (_, i) => -5 + 3 * Math.sin(2 * Math.PI * 128 * i / 1024));
    const result = paSpectrum(samples, 8);
    const peak = result.amplitudes.indexOf(Math.max(...result.amplitudes));
    expect(peak * result.binMHz).toBe(15.625);
    expect(result.amplitudes[peak]).toBeCloseTo(3, 4);
    expect(result.amplitudes[0]).toBeLessThan(0.00001);
  });
  it("pads partial frames and preserves the Nyquist frequency", () => {
    const result = paSpectrum(new Array(2032).fill(5), 8);
    expect(result.amplitudes.length).toBe(1025);
    expect(result.binMHz * 1024).toBe(62.5);
    expect(result.amplitudes.every((value) => value === 0)).toBe(true);
  });
  it("handles missing or invalid samples", () => {
    expect(paSpectrum([], 8).amplitudes).toEqual([]);
    expect(paSpectrum([1, 2, 3, NaN], 8).amplitudes).toEqual([]);
    expect(paSpectrum([1, 2, 3, 4], 0).amplitudes).toEqual([]);
  });
});
