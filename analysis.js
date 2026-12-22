"use strict";

// Run this function in a dedicated Worker. Its only inputs are PCM and the kit.
function analysisWorker() {
  const N = 4096, H = 512, bins = N / 2 + 1, stride = 88;
  const vector = n => new Float64Array(n);
  const cosine = vector(N/2), sine = vector(N/2), hann = vector(N);
  const reverse = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * N / 2);
    if (i < N/2) {
      cosine[i] = Math.cos(2 * Math.PI * i / N);
      sine[i] = -Math.sin(2 * Math.PI * i / N);
    }
  }

  // Radix-2 complex FFT. The 1/N factor for the inverse is applied at synthesis.
  function fft(re, im, inverse) {
    for (let i = 0; i < N; i++) {
      const j = reverse[i];
      if (j <= i) continue;
      const a = re[j], b = im[j];
      re[j] = re[i]; im[j] = im[i]; re[i] = a; im[i] = b;
    }
    const sign = inverse ? -1 : 1;
    for (let half = 1; half < N; half *= 2) {
      const step = N / (2 * half);
      for (let i = 0; i < N; i += half * 2) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const h = j + half;
          const c = cosine[k], s = sign * sine[k];
          const a = c * re[h] - s * im[h], b = s * re[h] + c * im[h];
          re[h] = re[j] - a; im[h] = im[j] - b;
          re[j] += a; im[j] += b;
        }
      }
    }
  }

  function dot(x, y) {
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += x[i] * y[i];
    return sum;
  }

  // Coordinate descent on the nonnegative least-squares problem. Reuse W'W.
  function solver(W) {
    const gram = W.map(a => Float64Array.from(W, b => dot(a,b)));
    const a = vector(16), rhs = vector(16);
    return function fit(v) {
      a.fill(0);
      let largest = 0;
      for (let j = 0; j < 16; j++) {
        rhs[j] = dot(W[j],v);
        largest = Math.max(largest, rhs[j]);
      }
      if (largest === 0) return a;
      for (let it = 0; it < 160; it++) {
        let change = 0;
        for (let j = 0; j < 16; j++) {
          const after = Math.max(0, a[j] + (rhs[j] - dot(gram[j],a)) / gram[j][j]);
          change = Math.max(change, Math.abs(a[j] - after));
          a[j] = after;
        }
        if (change < largest * 1e-8) break;
      }
      return a;
    };
  }

  function separate(channels, basis) {
    const [left, right] = channels, length = left.length;
    const W = Array.from({length:16}, (_,j) => basis.subarray(j*bins, (j+1)*bins));
    const fit = solver(W);
    const X = vector(N), Y = vector(N), v = vector(bins), sum = vector(bins);
    const re = vector(N), im = vector(N), norm = vector(N);
    const tracks = Array.from({length:8}, () => ({
      mask:vector(bins), l:vector(N), r:vector(N), power:vector(Math.ceil(length/stride))
    }));
    const lastCenter = Math.ceil(length / H) * H;
    // A circular overlap-add buffer holds just the active window of each part.
    for (let center = 0; center - N/2 < length; center += H) {
      const start = center - N/2;
      if (center <= lastCenter) {
        let nonzero = false;
        for (let i = 0; i < N; i++) {
          const j = start + i, inside = j >= 0 && j < length;
          X[i] = inside ? left[j] * hann[i] : 0;
          Y[i] = inside && right ? right[j] * hann[i] : 0;
          if (X[i] || Y[i]) nonzero = true;
          norm[j & (N-1)] += hann[i] * hann[i];
        }
        if (nonzero) {
          // Pack L+iR into a single FFT. Recover the two magnitudes by symmetry;
          // applying an even real mask preserves the respective channel phases.
          fft(X,Y,false);
          for (let k = 0; k < bins; k++) {
            const j = (N-k) & (N-1);
            const a = X[k], b = Y[k], c = X[j], d = Y[j];
            v[k] = right
              ? (Math.sqrt((a+c)**2 + (b-d)**2) + Math.sqrt((b+d)**2 + (a-c)**2)) / 4
              : Math.sqrt(a*a + b*b);
          }
          const act = fit(v);
          sum.fill(0);
          for (let p = 0; p < tracks.length; p++) {
            const mask = tracks[p].mask, j = p*2;
            for (let k = 0; k < bins; k++) {
              mask[k] = (W[j][k]*act[j] + W[j+1][k]*act[j+1]) ** 2;
              sum[k] += mask[k];
            }
          }
          for (const t of tracks) {
            let active = false;
            for (let k = 0; k < bins; k++) {
              const m = sum[k] > 0 ? t.mask[k] / sum[k] : 1/8;
              if (m) active = true;
              const j = (N-k) & (N-1);
              re[k] = X[k]*m; im[k] = Y[k]*m; re[j] = X[j]*m; im[j] = Y[j]*m;
            }
            if (!active) continue;
            fft(re,im,true);
            for (let i = 0; i < N; i++) {
              const j = (start+i) & (N-1);
              t.l[j] += re[i] * hann[i];
              if (right) t.r[j] += im[i] * hann[i];
            }
          }
        }
      }
      // Once no future window can contribute, reduce PCM to short power blocks.
      for (let j = start; j < start+H; j++) {
        const slot = j & (N-1), scale = 1 / (N * norm[slot]);
        if (j >= 0 && j < length) {
          const q = Math.floor(j / stride);
          for (let p = 0; p < 8; p++) {
            const t = tracks[p];
            const a = Math.fround(t.l[slot]*scale), b = Math.fround(t.r[slot]*scale);
            t.power[q] += right ? (a*a+b*b)/2 : a*a;
          }
        }
        norm[slot] = 0;
        for (let p = 0; p < 8; p++) tracks[p].l[slot] = tracks[p].r[slot] = 0;
      }
      if (center % (H*32) === 0) self.postMessage({progress:Math.min(99,Math.round(100*center/lastCenter))});
    }
    return tracks.map(({power}) => {
      const db = new Float32Array(power.length);
      for (let i = 0; i < db.length; i++) {
        let total = 0;
        for (let k = Math.max(0,i-3); k < Math.min(power.length,i+3); k++) total += power[k];
        db[i] = 10*Math.log10(Math.max(1e-12,total/(6*stride)));
      }
      const sorted = db.slice().sort();
      function percentile(p) {
        const x = p*(sorted.length-1), a = Math.floor(x);
        return sorted[a] + (x-a)*(sorted[Math.ceil(x)]-sorted[a]);
      }
      const strong = Math.max(percentile(.999), sorted[sorted.length-1]-6);
      return {db, strong, threshold:Math.max(-65,percentile(.2)+10,strong-9)};
    });
  }

  self.onmessage = ({data}) => {
    try {
      const levels = separate(data.channels, data.basis);
      self.postMessage({levels},levels.map(t => t.db.buffer));
    } catch (err) {
      self.postMessage({error:err.message});
    }
  };
}
