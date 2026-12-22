"use strict";

const $ = id => document.getElementById(id);
const order = [6, 7, 5, 2, 3, 4, 1, 0];
const rate = 44100;
let generation = 0, worker, downloadURL, nameBase, recording, levels, hits, score;
let duration = 0, pos = 0, playing = false, original = false;
let context, startTime, nextNote, timer, animation;
const voices = [], sources = new Set();
const clamp = (x, a, b) => Math.max(a, Math.min(x, b));
function bytes(str) {
  const raw = atob(str), data = new Uint8Array(raw.length);
  for (let i=0; i<raw.length; i++) data[i] = raw.charCodeAt(i);
  return data;
}
function format(sec) {
  const t = Math.max(0, Math.floor(sec*10));
  return Math.floor(t/600) + ":" + String(Math.floor(t/10)%60).padStart(2,"0") + "." + t%10;
}
function view(id) {
  for (const section of ["intro", "busy", "result"]) $(section).hidden = section !== id;
  $("error").hidden = true;
}
function clearJob() {
  generation++;
  stop(0);
  if (worker) worker.terminate();
  worker = null;
  if (downloadURL) URL.revokeObjectURL(downloadURL);
  downloadURL = null;
  $("save").removeAttribute("href");
  recording = levels = hits = score = null;
  duration = 0;
  $("file").value = "";
  view("intro");
}
function fail(message) {
  clearJob();
  $("error").textContent = message;
  $("error").hidden = false;
}
async function convert(file) {
  clearJob();
  const id = generation;
  const name = file ? file.name : "drums_mix.wav";
  if (!/\.wav$/i.test(name)) return fail("拡張子が .wav の音源を1つ選んでください。");
  nameBase = name.slice(0,-4) || "drums";
  document.querySelectorAll(".filename").forEach(el => el.textContent = name);
  view("busy");
  $("task").textContent = "WAVを読み込んでいます";
  $("progress").removeAttribute("value");
  $("percent").textContent = "";
  try {
    const input = file ? await file.arrayBuffer() : bytes(kit.demo).buffer;
    if (id !== generation) return;
    const sig = new TextDecoder().decode(new Uint8Array(input,0,Math.min(input.byteLength,12)));
    if (!/^(RIFF|RF64|RIFX)/.test(sig) || sig.slice(8) !== "WAVE") {
      return fail("WAVのヘッダーが見つかりません。PCM または float のWAVを書き出してお試しください。");
    }
    // Use one time base for the template spectra and the incoming audio.
    const decoder = new OfflineAudioContext(2,1,rate);
    const buffer = await decoder.decodeAudioData(input);
    if (id !== generation) return;
    if (!buffer.length || ![1,2].includes(buffer.numberOfChannels)) {
      return fail("音声を含むモノラルかステレオのWAVを選んでください。");
    }
    recording = buffer;
    duration = buffer.duration;
    const channels = Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i).slice());
    const basis = new Float32Array(bytes(kit.basis).buffer);
    const workerURL = URL.createObjectURL(new Blob(["(",analysisWorker.toString(),")()"],{type:"text/javascript"}));
    try { worker = new Worker(workerURL); }
    finally { URL.revokeObjectURL(workerURL); }
    $("task").textContent = "8パートに分けて打点を解析しています";
    const analysisError = () => {
      if (id === generation) fail("解析に失敗しました。ページを開き直すか、短い区間でお試しください。");
    };
    worker.onerror = analysisError;
    worker.onmessage = ({data}) => {
      if (id !== generation) return;
      if (data.error) return analysisError();
      if (data.progress != null) {
        $("progress").value = data.progress;
        $("percent").textContent = data.progress+"%";
        return;
      }
      worker.terminate();
      worker = null;
      levels = data.levels;
      original = false;
      updateMode();
      $("seek").max = duration;
      view("result");
      defaults();
      $("title").focus({preventScroll:true});
    };
    worker.postMessage({channels,basis},[basis.buffer,...channels.map(ch=>ch.buffer)]);
  } catch (err) {
    if (id === generation) fail("WAVを読み込めませんでした。ファイルの形式や長さを確認してください。");
  }
}
function defaults() {
  $("tempo").value = 120;
  $("grid").value = "0";
  $("gain").value = 0;
  redetect();
}
function redetect() {
  const sensitivity = Number($("gain").value);
  $("amount").textContent = sensitivity === 0 ? "標準" :
    (sensitivity > 0 ? "＋" : "−") + Math.abs(sensitivity) + " dB";
  hits = levels.map(track => detectHits(track,duration,-sensitivity));
  rebuild();
}
function rebuild() {
  const valid = $("tempo").validity.valid;
  $("save").hidden = !valid;
  if (!valid) {
    $("warning").textContent = "BPM は20〜400の範囲で指定してください。";
    $("warning").hidden = false;
    return;
  }
  const bpm = $("tempo").valueAsNumber;
  score = scoreHits(hits,duration,bpm,Number($("grid").value));
  const total = score.notes.length;
  $("info").textContent = format(duration) + "　/　" + total.toLocaleString("ja-JP") + " 打　/　" + bpm + " BPM";
  $("warning").hidden = total !== 0;
  $("warning").textContent = "打点がありません。感度を上げてみてください。この状態では休符だけのMIDIになります。";
  $("keys").replaceChildren();
  const counts = new Array(8).fill(0);
  for (const note of score.notes) counts[note.part]++;
  for (const p of order) {
    const row = document.createElement("div"), number = document.createElement("small");
    row.textContent = instruments[p][0];
    number.textContent = counts[p];
    row.append(number);
    $("keys").append(row);
  }
  $("score").setAttribute("aria-label",instruments.map(([s],i)=>s+" "+counts[i]+"打").join("、"));
  if (downloadURL) URL.revokeObjectURL(downloadURL);
  downloadURL = URL.createObjectURL(new Blob([midiBytes(score)], {type:"audio/midi"}));
  $("save").href = downloadURL;
  $("save").download = nameBase + ".mid";
  if (playing && !original) start(current());
  paint();
}
$("choose").onclick = () => $("file").click();
$("new").onclick = () => {clearJob(); $("choose").focus();};
$("file").onchange = () => {const f = $("file").files[0]; if (f) convert(f);};
$("demo").onclick = () => convert(null);
$("cancel").onclick = () => {clearJob(); $("choose").focus();};
$("drop").ondragover = e => {e.preventDefault(); $("drop").classList.add("hover");};
$("drop").ondragleave = () => $("drop").classList.remove("hover");
$("drop").ondrop = e => {
  e.preventDefault();
  $("drop").classList.remove("hover");
  if (e.dataTransfer.files.length !== 1) return fail("WAVを1つずつドロップしてください。");
  convert(e.dataTransfer.files[0]);
};
$("reset").onclick = defaults;
$("tempo").oninput = rebuild;
$("grid").onchange = rebuild;
$("gain").oninput = redetect;

// Keep the canvas time scale and the playback cursor on the audio clock.
function windowAt(t) {
  const width = $("score").clientWidth;
  const span = width < 410 ? 6 : 12;
  const start = Math.max(0, Math.floor(Math.min(t,duration-1e-6)/span)*span);
  return [start,Math.min(start+span,duration)];
}
function paint() {
  if (!score || !duration || $("result").hidden) return;
  $("clock").textContent = format(pos)+" / "+format(duration);
  $("seek").value = pos;
  const canvas = $("score"), c = canvas.getContext("2d");
  const w = canvas.clientWidth, h = canvas.clientHeight, ratio = window.devicePixelRatio || 1;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w*ratio) || canvas.height !== Math.round(h*ratio)) {
    canvas.width = Math.round(w*ratio);
    canvas.height = Math.round(h*ratio);
  }
  c.setTransform(ratio,0,0,ratio,0,0);
  c.clearRect(0,0,w,h);
  const [left,right] = windowAt(pos), x = s => w*(s-left)/(right-left);
  const top = 22, bottom = h-25, row = (bottom-top)/8;
  for (let i=0;i<8;i++) {
    c.fillStyle = i%2 ? "#ffffff09" : "#ffffff11";
    c.fillRect(0,top+i*row,w,row-1);
  }
  c.font = "11px ui-monospace, monospace";
  const beat = 480/score.ticksPerSec;
  let labelEnd = -1;
  for (let i=Math.ceil(left/beat);i*beat<right;i++) {
    const at = Math.round(x(i*beat));
    c.fillStyle = i%4 ? "#ffffff18" : "#ffffff44";
    c.fillRect(at,top,1,bottom-top);
    if (i%4===0 && at>labelEnd && at<w-22) {
      c.fillStyle = "#afc9c9";
      c.fillText(String(1+i/4),at+3,14);
      labelEnd = at+42;
    }
  }
  const seconds = Math.max(1,Math.ceil(60*(right-left)/w));
  c.fillStyle = "#afc9c9";
  for (let s=Math.ceil(left);s<right;s+=seconds) {
    if (x(s)<w-53) c.fillText(format(s).slice(0,-2),x(s)+2,h-7);
  }
  for (const n of score.notes) {
    const a = n.tick/score.ticksPerSec, b = n.end/score.ticksPerSec;
    if (a>=right) break;
    if (b<=left) continue;
    c.fillStyle = n.part<2 ? "#8cf4d1" : n.part<5 ? "#8dcff9" : "#ffcca1";
    c.globalAlpha = .45+.55*n.velocity/127;
    c.fillRect(x(a),top+order.indexOf(n.part)*row+6,Math.max(3,x(b)-x(a)-1),row-12);
  }
  c.globalAlpha = 1;
  const cursor = clamp(x(pos),1,w-1);
  c.fillStyle = "#fff";
  c.fillRect(cursor-1,top-5,2,bottom-top+5);
  c.fillRect(cursor-4,top-5,8,4);
}

function current() {
  return playing ? clamp(context.currentTime-startTime,0,duration) : pos;
}
function stop(at) {
  playing = false;
  clearInterval(timer);
  cancelAnimationFrame(animation);
  for (const s of sources) {
    s.stop();
    s.disconnect();
  }
  sources.clear();
  pos = at;
  $("play").textContent = "▶ 再生";
  paint();
}
function voice(part) {
  if (!voices[part]) {
    const pcm = new Int16Array(bytes(kit.voices[part]).buffer);
    const sound = context.createBuffer(1,pcm.length,22050);
    const samples = sound.getChannelData(0);
    for (let i=0;i<pcm.length;i++) samples[i] = pcm[i]/32768;
    voices[part] = sound;
  }
  return voices[part];
}
function sound(buffer,time,volume) {
  const now = context.currentTime;
  const offset = Math.max(0,now-time);
  if (offset>=buffer.duration) return;
  const source = context.createBufferSource(), gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = volume;
  source.connect(gain).connect(context.destination);
  source.onended = () => sources.delete(source);
  sources.add(source);
  source.start(Math.max(time,now),offset);
}
function schedule() {
  const horizon = current()+.25;
  while (nextNote<score.notes.length) {
    const n = score.notes[nextNote], t = n.tick/score.ticksPerSec;
    if (t>horizon) break;
    nextNote++;
    const mix = [.95,.8,.74,.65,.72,.41,.58,.62];
    sound(voice(n.part),startTime+t,.38*mix[n.part]*n.velocity/115);
  }
}
function follow() {
  pos = current();
  if (pos>=duration) return stop(duration);
  paint();
  animation = requestAnimationFrame(follow);
}
function start(at) {
  stop(at);
  try {
    if (!context) context = new AudioContext();
    if (context.state!=="running") context.resume().catch(playbackError);
    playing = true;
    $("play").textContent = "Ⅱ 一時停止";
    startTime = context.currentTime+.025-at;
    if (original) sound(recording,startTime,.7);
    else {
      nextNote = 0;
      while (nextNote<score.notes.length && score.notes[nextNote].tick/score.ticksPerSec<at-2) nextNote++;
      schedule();
      timer = setInterval(schedule,70);
    }
    animation = requestAnimationFrame(follow);
  } catch (error) { playbackError(); }
}
function playbackError() {
  stop(pos);
  $("warning").textContent = "試聴できませんでした。保存したMIDIはDAWで確認できます。";
  $("warning").hidden = false;
}
function seek(t) {
  if (playing && t<duration) start(t);
  else stop(t);
}
function updateMode() {
  $("original").setAttribute("aria-pressed",original);
  $("midi").setAttribute("aria-pressed",!original);
  if (playing) start(current());
}
$("play").onclick = () => playing ? stop(current()) : start(pos>=duration ? 0 : pos);
$("midi").onclick = () => { original = false; updateMode(); };
$("original").onclick = () => { original = true; updateMode(); };
$("rewind").onclick = () => seek(0);
$("seek").oninput = () => seek(Number($("seek").value));
$("score").onclick = e => {
  const [a,b] = windowAt(pos), rect = $("score").getBoundingClientRect();
  seek(a+(b-a)*clamp((e.clientX-rect.left)/rect.width,0,1));
};
window.addEventListener("resize",paint);
window.addEventListener("pagehide",() => stop(current()));
