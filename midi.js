"use strict";

const instruments = [
  ["キック",36], ["スネア",38], ["ハイタム",48], ["ロータム",45],
  ["フロアタム",41], ["ハイハット",42], ["クラッシュ",49], ["ライド",51]
];

function detectHits({db, strong, threshold}, duration, offset) {
  const dt = 88/44100, on = threshold+offset;
  const gap = Math.round(.070/dt), hold = Math.round(.024/dt), lookback = Math.round(.020/dt);
  const intervals = [];
  let first = -1, last = -gap, quiet = 0;
  for (let i = 0; i < db.length; i++) {
    if (first !== -1) {
      quiet = db[i] < on-6 ? quiet+1 : 0;
      if (quiet >= hold) {
        intervals.push([first,i-quiet+1]);
        first = -1;
      }
    }
    if (db[i] < on || i-last < gap) continue;
    if (first !== -1) {
      if (db[i] - (db[i-lookback] ?? -120) < 6) continue;
      intervals.push([first,i]);
    }
    last = first = i;
    quiet = 0;
  }
  if (first !== -1) intervals.push([first,db.length]);
  if (!intervals.length) return [];
  const lengths = intervals.map(([a,b]) => b-a).sort((a,b)=>a-b);
  const mid = Math.floor(lengths.length/2);
  const median = lengths.length%2 ? lengths[mid] : (lengths[mid-1]+lengths[mid])/2;
  const minLength = Math.min(.04,median*dt/3);
  const hits = [];
  for (const [a,b] of intervals) {
    if ((b-a)*dt < minLength) continue;
    let peak = -120;
    for (let i = a; i < Math.min(b,a+Math.round(.06/dt)); i++) peak = Math.max(peak,db[i]);
    const velocity = Math.max(1,Math.min(127,Math.round(115+4*(peak-strong))));
    hits.push({start:a*dt, end:Math.min(duration,b*dt), velocity});
  }
  return hits;
}

// Use the same rounded ticks for preview, display and the actual SMF.
function scoreHits(parts, duration, bpm, grid) {
  const tempo = Math.round(60000000 / bpm);
  const ticksPerSec = 480000000 / tempo;
  const step = grid ? 1920/grid : 1;
  const last = Math.max(1,Math.round(duration*ticksPerSec));
  const notes = [];
  parts.forEach((hits,part) => {
    let prev;
    for (const h of hits) {
      const tick = Math.min(Math.round(h.start*ticksPerSec/step),Math.floor((last-1)/step))*step;
      const end = Math.min(last,tick+Math.max(1,Math.round((h.end-h.start)*ticksPerSec)));
      if (prev && prev.tick === tick) {
        prev.end = Math.max(prev.end,end);
        prev.velocity = Math.max(prev.velocity,h.velocity);
      } else {
        if (prev) prev.end = Math.min(prev.end,tick);
        prev = {part,tick,end,velocity:h.velocity,key:instruments[part][1]};
        notes.push(prev);
      }
    }
  });
  notes.sort((a,b)=>a.tick-b.tick || a.key-b.key);
  return {notes,tempo,ticksPerSec,last};
}

function midiBytes({notes, tempo, last}) {
  const events = [];
  for (const n of notes) {
    events.push([n.tick,0x99,n.key,n.velocity],[n.end,0x89,n.key,0]);
  }
  events.sort((a,b)=>a[0]-b[0] || a[1]-b[1] || a[2]-b[2]);
  events.push([last,255,47,0]);
  const track = [0,255,81,3,tempo>>16,(tempo>>8)&255,tempo&255,0,255,88,4,4,2,24,8];
  let previous = 0;
  for (const [tick,...body] of events) {
    let delta = tick-previous;
    const bytes = [delta & 127];
    while ((delta = Math.floor(delta/128)) > 0) bytes.unshift(128 | (delta & 127));
    track.push(...bytes,...body);
    previous = tick;
  }
  const file = new Uint8Array(22+track.length);
  file.set([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107]);
  new DataView(file.buffer).setUint32(18,track.length);
  file.set(track,22);
  return file;
}
