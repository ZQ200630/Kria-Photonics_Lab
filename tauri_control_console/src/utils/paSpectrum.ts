import FFT from "fft.js";

export function spectrumRelativeDb(amplitudes: number[]): number[] {
  const peak = amplitudes.reduce((max, value) => Math.max(max, value), 0);
  if (peak <= 0) return [];
  return amplitudes.map((value) => Math.max(-80, 20 * Math.log10(Math.max(value / peak, 0.0001))));
}

export function paSpectrum(samples: number[], intervalNs: number) {
  if (samples.length < 4 || !Number.isFinite(intervalNs) || intervalNs <= 0 || samples.some((v) => !Number.isFinite(v))) {
    return { amplitudes: [] as number[], binMHz: 0 };
  }
  const size = 2 ** Math.ceil(Math.log2(samples.length));
  const fft = new FFT(size);
  const input = new Array<number>(size).fill(0);
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  let windowSum = 0;
  samples.forEach((value, index) => {
    const weight = 0.5 * (1 - Math.cos(2 * Math.PI * index / (samples.length - 1)));
    input[index] = (value - mean) * weight;
    windowSum += weight;
  });
  const output = fft.createComplexArray();
  fft.realTransform(output, input);
  const amplitudes = Array.from({ length: size / 2 + 1 }, (_, bin) => {
    const scale = bin === 0 || bin === size / 2 ? 1 : 2;
    return scale * Math.hypot(output[2 * bin], output[2 * bin + 1]) / windowSum;
  });
  return { amplitudes, binMHz: 1000 / intervalNs / size };
}
