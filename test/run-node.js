#!/usr/bin/env node
/* Node harness: run the same analysis.js on the generated WAVs and score it. */
const fs = require('fs');
const path = require('path');
const L = require('../analysis.js');

function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not a wav');
  let pos = 12, fmt = null, data = null;
  while (pos < buf.length - 8) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(pos + 8),
        channels: buf.readUInt16LE(pos + 10),
        sampleRate: buf.readUInt32LE(pos + 12),
        bits: buf.readUInt16LE(pos + 22)
      };
    } else if (id === 'data') {
      data = buf.subarray(pos + 8, pos + 8 + size);
    }
    pos += 8 + size + (size % 2);
  }
  const { channels, bits, sampleRate } = fmt;
  const bytes = bits / 8;
  const frames = Math.floor(data.length / (bytes * channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) {
      const o = (i * channels + c) * bytes;
      s += bits === 16 ? data.readInt16LE(o) / 32768 : data.readFloatLE(o);
    }
    out[i] = s / channels;
  }
  return { samples: out, sampleRate };
}

function score(truth, detected) {
  const used = new Set();
  let correct = 0;
  const detail = [];
  for (const t of truth) {
    let hit = -1;
    for (let i = 0; i < detected.length; i++) {
      if (used.has(i)) continue;
      const d = detected[i];
      if (d.midi === t.midi && Math.abs(d.start - t.start) <= 0.12) { hit = i; break; }
    }
    if (hit >= 0) { used.add(hit); correct++; }
    detail.push({ truth: t.name, at: t.start, hit: hit >= 0 });
  }
  const extra = detected.length - used.size;
  return { correct, truth: truth.length, detected: detected.length, extra, detail };
}

const cases = ['mono_scale_120', 'poly_chords_100', 'mono_fast_140'];
const results = [];
for (const name of cases) {
  const wav = path.join(__dirname, name + '.wav');
  const meta = JSON.parse(fs.readFileSync(path.join(__dirname, name + '.json'), 'utf8'));
  const { samples, sampleRate } = readWav(wav);
  const modes = name.startsWith('mono') ? ['mono', 'poly'] : ['poly', 'mono'];
  for (const mode of modes) {
    const t0 = Date.now();
    const res = L.analyze(samples, sampleRate, { mode });
    const ms = Date.now() - t0;
    const s = score(meta.notes, res.notes);
    const row = {
      case: name, mode,
      bpmTruth: meta.bpm, bpmDetected: res.bpm,
      bpmErr: +(res.bpm - meta.bpm).toFixed(1),
      key: res.key.name, keyScore: res.key.score,
      notes: `${s.correct}/${s.truth}`, extra: s.extra, detected: s.detected,
      ms, firstNotes: res.notes.slice(0, 8).map(n => `${n.name}@${n.start}`)
    };
    results.push(row);
    console.log(JSON.stringify(row));
    if (mode === modes[0] && s.correct < s.truth) {
      console.log('  missed:', s.detail.filter(d => !d.hit).map(d => d.truth + '@' + d.at).join(', '));
      console.log('  got   :', res.notes.map(n => n.name + '@' + n.start).join(', '));
    }
  }
}
fs.writeFileSync(path.join(__dirname, 'results-node.json'), JSON.stringify(results, null, 1));
