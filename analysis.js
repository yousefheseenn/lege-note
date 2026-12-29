/* Lege Note — تحليل الصوت (بدون أي مكتبات، يشتغل في المتصفح و في Node) */
(function (global) {
  'use strict';

  var TARGET_SR = 22050;   // معدل العينات المستخدم في التحليل
  var FRAME = 4096;        // حجم الإطار (FFT)
  var HOP = 512;           // خطوة الإطار
  var MAX_SECONDS = 300;   // أقصى مدة يتم تحليلها

  /* ---------- أدوات عامة ---------- */

  function mixToMono(channels) {
    if (!channels || !channels.length) return new Float32Array(0);
    if (channels.length === 1) return channels[0];
    var n = channels[0].length;
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var s = 0;
      for (var c = 0; c < channels.length; c++) s += channels[c][i] || 0;
      out[i] = s / channels.length;
    }
    return out;
  }

  // إعادة معايرة الترددات مع فلتر تمرير منخفض بسيط عند التنزيل
  function resample(data, sr, target) {
    if (!sr || sr === target) return data;
    var ratio = target / sr;
    if (ratio >= 1) {
      var nUp = Math.floor(data.length * ratio);
      var up = new Float32Array(nUp);
      for (var i = 0; i < nUp; i++) {
        var x = i / ratio, i0 = Math.floor(x), f = x - i0;
        up[i] = (data[i0] || 0) * (1 - f) + (data[i0 + 1] || 0) * f;
      }
      return up;
    }
    // تنزيل: متوسط متحرك بطول ~ sr/target لتقليل الأخطاء
    var L = Math.max(2, Math.round(sr / target));
    var n = Math.floor(data.length * ratio);
    var out = new Float32Array(n);
    var acc = 0;
    for (var k = 0; k < Math.min(L, data.length); k++) acc += data[k];
    for (var j = 0; j < n; j++) {
      var src = Math.min(data.length - 1, Math.floor(j / ratio));
      var lo = Math.max(0, src - (L >> 1));
      var sum = 0, cnt = 0;
      for (var m = lo; m < Math.min(data.length, lo + L); m++) { sum += data[m]; cnt++; }
      out[j] = cnt ? sum / cnt : 0;
    }
    return out;
  }

  function makeFFT(n) {
    var levels = Math.round(Math.log(n) / Math.LN2);
    var cosT = new Float32Array(n / 2), sinT = new Float32Array(n / 2);
    for (var i = 0; i < n / 2; i++) {
      cosT[i] = Math.cos(2 * Math.PI * i / n);
      sinT[i] = Math.sin(2 * Math.PI * i / n);
    }
    var rev = new Uint32Array(n);
    for (var j = 0; j < n; j++) {
      var x = j, r = 0;
      for (var b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[j] = r >>> 0;
    }
    return function (re, im) {
      for (var i2 = 0; i2 < n; i2++) {
        var j2 = rev[i2];
        if (j2 > i2) {
          var tr = re[i2]; re[i2] = re[j2]; re[j2] = tr;
          var ti = im[i2]; im[i2] = im[j2]; im[j2] = ti;
        }
      }
      for (var size = 2; size <= n; size <<= 1) {
        var half = size >> 1, step = n / size;
        for (var i3 = 0; i3 < n; i3 += size) {
          for (var j3 = 0, k = 0; j3 < half; j3++, k += step) {
            var c = cosT[k], s = sinT[k];
            var a = i3 + j3, bIdx = a + half;
            var xr = re[bIdx], xi = im[bIdx];
            var tRe = xr * c + xi * s;
            var tIm = xi * c - xr * s;
            re[bIdx] = re[a] - tRe; im[bIdx] = im[a] - tIm;
            re[a] += tRe; im[a] += tIm;
          }
        }
      }
    };
  }

  function hann(n) {
    var w = new Float32Array(n);
    for (var i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
    return w;
  }

  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function freqToMidi(f) { return 69 + 12 * Math.log(f / 440) / Math.LN2; }

  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function midiToName(m) {
    var r = Math.round(m);
    return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
  }


  /* ---------- مظروف البدء (للتصحيح الزمني) ---------- */

  function computeOnsetEnv(samples) {
    var frame = 512, hop = 64;
    var n = Math.max(1, Math.floor((samples.length - frame) / hop) + 1);
    var rms = new Float32Array(n);
    for (var f = 0; f < n; f++) {
      var off = f * hop, s = 0;
      for (var i = 0; i < frame; i++) { var v = samples[off + i] || 0; s += v * v; }
      rms[f] = Math.sqrt(s / frame);
    }
    var diff = new Float32Array(n);
    for (var k = 1; k < n; k++) diff[k] = Math.max(0, rms[k] - rms[k - 1]);
    return { diff: diff, hopTime: hop / TARGET_SR };
  }

  function refineStart(t, onset) {
    var hopTime = onset.hopTime, diff = onset.diff;
    var c = Math.round(t / hopTime);
    var back = Math.round(0.16 / hopTime), fwd = Math.round(0.06 / hopTime);
    var lo = Math.max(1, c - back), hi = Math.min(diff.length - 1, c + fwd);
    var best = -1, bi = c, sum = 0, cnt = 0;
    for (var i = lo; i <= hi; i++) {
      if (diff[i] > best) { best = diff[i]; bi = i; }
      sum += diff[i]; cnt++;
    }
    var mean = cnt ? sum / cnt : 0;
    if (best <= 0 || best < mean * 1.8) return t;
    return Math.max(0, bi * hopTime - 0.004);
  }

  /* ---------- تحليل رئيسي ---------- */

  // samples: Float32Array أحادي عند sr
  function analyze(samples, sr, opts) {
    opts = opts || {};
    var mode = opts.mode === 'mono' ? 'mono' : 'poly';
    var onProgress = opts.onProgress || function () {};

    var mono = resample(samples, sr, TARGET_SR);
    var maxLen = Math.floor(MAX_SECONDS * TARGET_SR);
    if (mono.length > maxLen) mono = mono.subarray(0, maxLen);

    var duration = mono.length / TARGET_SR;
    var frameRate = TARGET_SR / HOP;
    var win = hann(FRAME);
    var fft = makeFFT(FRAME);
    var bins = FRAME / 2;
    var nFrames = Math.max(1, Math.floor((mono.length - FRAME) / HOP) + 1);
    var re = new Float32Array(FRAME), im = new Float32Array(FRAME);
    var mag = new Float32Array(bins);
    var prevMag = new Float32Array(bins);

    var flux = new Float32Array(nFrames);
    var chroma = new Float64Array(12);
    var energy = new Float32Array(nFrames);
    var framePitches = new Array(nFrames); // لكل إطار: [{midi, strength}]
    var monoPitch = new Float32Array(nFrames);
    var monoSal = new Float32Array(nFrames);

    var binHz = TARGET_SR / FRAME;

    for (var f = 0; f < nFrames; f++) {
      var off = f * HOP;
      for (var i = 0; i < FRAME; i++) { re[i] = (mono[off + i] || 0) * win[i]; im[i] = 0; }
      fft(re, im);

      var maxM = 0, e = 0;
      for (var k = 0; k < bins; k++) {
        var m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        mag[k] = m;
        if (m > maxM) maxM = m;
        e += m * m;
      }
      energy[f] = e;

      // تدفق طيفي (onsets)
      var fl = 0;
      for (var k2 = 1; k2 < bins; k2++) {
        var d = Math.sqrt(mag[k2]) - Math.sqrt(prevMag[k2]);
        if (d > 0) fl += d;
        prevMag[k2] = mag[k2];
      }
      flux[f] = fl;

      // كروما للمفتاح
      if (e > 1e-9) {
        for (var k3 = 2; k3 < bins; k3++) {
          var hz = k3 * binHz;
          if (hz < 65 || hz > 4000) continue;
          var pc = ((Math.round(12 * Math.log(hz / 440) / Math.LN2) + 69) % 12 + 12) % 12;
          chroma[pc] += mag[k3] * mag[k3];
        }
      }

      if (mode === 'poly') {
        framePitches[f] = polyPitches(mag, bins, binHz, maxM);
      } else {
        var r2 = monoPitchFrame(mag, bins, binHz, maxM);
        monoPitch[f] = r2.midi;
        monoSal[f] = r2.salience;
      }

      if ((f & 255) === 0) onProgress(f / nFrames);
    }
    onProgress(0.9);

    var tempo = estimateTempo(flux, frameRate);
    var key = estimateKey(chroma);

    var notes;
    if (mode === 'poly') notes = buildPolyNotes(framePitches, frameRate, FRAME);
    else notes = buildMonoNotes(monoPitch, monoSal, frameRate, FRAME);

    var onset = computeOnsetEnv(mono);
    for (var ni = 0; ni < notes.length; ni++) {
      var nn = notes[ni];
      var ref = refineStart(nn.start, onset);
      var endT = nn.start + nn.duration;
      nn.start = Math.round(ref * 1000) / 1000;
      nn.duration = Math.max(0.05, Math.round((endT - ref) * 1000) / 1000);
    }

    onProgress(1);

    return {
      duration: duration,
      sampleRate: TARGET_SR,
      bpm: tempo.bpm,
      bpmConfidence: tempo.confidence,
      beatTimes: tempo.beats,
      key: key,
      notes: notes,
      chroma: Array.prototype.slice.call(chroma),
      mode: mode,
      frameRate: frameRate,
      truncated: mono.length >= maxLen
    };
  }

  /* ---------- كشف النوتات المتعددة ---------- */

  function magAt(mag, bins, binHz, freq) {
    var bin = freq / binHz;
    var i = Math.round(bin);
    if (i < 1 || i >= bins - 1) return 0;
    var best = 0;
    for (var d = -1; d <= 1; d++) {
      var v = mag[i + d] || 0;
      if (v > best) best = v;
    }
    return best;
  }

  function polyPitches(mag, bins, binHz, maxM) {
    if (maxM <= 0) return [];
    var floor = maxM * 0.006;
    var peaks = [];
    for (var k = 2; k < bins - 1; k++) {
      var v = mag[k];
      if (v < floor) continue;
      if (v > mag[k - 1] && v >= mag[k + 1]) {
        // استيفاء قطعي لتردد أدق
        var a = mag[k - 1], b = v, c = mag[k + 1];
        var denom = (a - 2 * b + c);
        var delta = denom !== 0 ? 0.5 * (a - c) / denom : 0;
        if (delta > 0.5) delta = 0.5; if (delta < -0.5) delta = -0.5;
        peaks.push({ freq: (k + delta) * binHz, mag: v });
      }
    }
    if (!peaks.length) return [];
    peaks.sort(function (p, q) { return q.mag - p.mag; });
    if (peaks.length > 60) peaks = peaks.slice(0, 60);

    // مرشحو النغمة: كل قمة، و نصفها، و ثلثها
    var cands = [];
    for (var p = 0; p < peaks.length; p++) {
      var f0s = [peaks[p].freq, peaks[p].freq / 2];
      for (var q = 0; q < f0s.length; q++) {
        var f0 = f0s[q];
        if (f0 < 70 || f0 > 2200) continue;
        var score = 0;
        for (var h = 1; h <= 10; h++) {
          var hf = f0 * h;
          if (hf > 9000) break;
          score += magAt(mag, bins, binHz, hf) / Math.pow(h, 0.8);
        }
        // لازم يكون فيه دعم فعلي للتردد الأساسي أو التوافقيات الأولى
        var fund = magAt(mag, bins, binHz, f0);
        var h2 = magAt(mag, bins, binHz, f0 * 2);
        var h3 = magAt(mag, bins, binHz, f0 * 3);
        var h4 = magAt(mag, bins, binHz, f0 * 4);
        // لازم الأساسي موجود: يمنع أخطاء الأوكتاف لتحت
        if (fund < maxM * 0.02 || fund < h2 * 0.2) continue;
        // لازم توافقيات حقيقية فوق الأساسي: يمنع الطبل و الضوضاء
        var harmCount = 0;
        if (h2 >= maxM * 0.012) harmCount++;
        if (h3 >= maxM * 0.012) harmCount++;
        if (h4 >= maxM * 0.012) harmCount++;
        if (harmCount < 2) continue;
        cands.push({ midi: Math.round(freqToMidi(f0)), f0: f0, score: score, fund: fund });
      }
    }
    if (!cands.length) return [];
    cands.sort(function (a2, b2) { return b2.score - a2.score; });
    var best = cands[0].score;
    var accepted = [];
    for (var ci = 0; ci < cands.length; ci++) {
      var cd = cands[ci];
      if (cd.score < best * 0.5) break;
      var ok = true;
      for (var ai = 0; ai < accepted.length; ai++) {
        var ap = accepted[ai];
        if (Math.abs(cd.midi - ap.midi) <= 0.6) { ok = false; break; }
        // رفض التوافقيات: النغمة الجديدة أعلى بأوكتاف/خماس ... من مقبولة
        var ratio = cd.midi - ap.midi;
        for (var hh = 2; hh <= 8; hh++) {
          var expect = 12 * Math.log(hh) / Math.LN2;
          if (Math.abs(ratio - expect) < 0.7) { ok = false; break; }
        }
        if (!ok) break;
      }
      if (!ok) continue;
      accepted.push({ midi: cd.midi, strength: cd.score / best });
      if (accepted.length >= 8) break;
    }
    return accepted;
  }

  function buildPolyNotes(framePitches, frameRate, frameSize) {
    var byPitch = {};
    for (var f = 0; f < framePitches.length; f++) {
      var list = framePitches[f] || [];
      for (var i = 0; i < list.length; i++) {
        var p = list[i].midi;
        if (!byPitch[p]) byPitch[p] = { on: [], str: [] };
        byPitch[p].on.push(f);
        byPitch[p].str.push(list[i].strength);
      }
    }
    var notes = [];
    var minFrames = 5;
    for (var key in byPitch) {
      var frames = byPitch[key].on, strs = byPitch[key].str;
      var start = frames[0], prev = frames[0], acc = strs[0], cnt = 1;
      for (var j = 1; j < frames.length; j++) {
        if (frames[j] - prev <= 2) { prev = frames[j]; acc += strs[j]; cnt++; }
        else {
          pushNote(notes, +key, start, prev, acc / cnt, frameRate, frameSize, minFrames);
          start = frames[j]; prev = frames[j]; acc = strs[j]; cnt = 1;
        }
      }
      pushNote(notes, +key, start, prev, acc / cnt, frameRate, frameSize, minFrames);
    }
    notes.sort(function (a, b) { return a.start - b.start || a.midi - b.midi; });
    return notes;
  }

  function pushNote(out, midi, startFrame, endFrame, strength, frameRate, frameSize, minFrames) {
    var lenFrames = endFrame - startFrame + 1;
    if (lenFrames < minFrames) return;
    var start = (startFrame * HOP + frameSize / 2) / TARGET_SR;
    var end = (endFrame * HOP + frameSize * 0.85) / TARGET_SR;
    out.push({
      midi: midi,
      name: midiToName(midi),
      start: Math.round(start * 1000) / 1000,
      duration: Math.max(0.05, Math.round((end - start) * 1000) / 1000),
      velocity: Math.max(24, Math.min(127, Math.round(30 + 97 * strength)))
    });
  }

  /* ---------- كشف اللحن الواحد ---------- */

  function monoPitchFrame(mag, bins, binHz, maxM) {
    if (maxM <= 0) return { midi: 0, salience: 0 };
    var best = { midi: 0, salience: 0, score: 0 };
    var loMidi = 36, hiMidi = 96;
    var step = 0.5; // نصف تون
    for (var m = loMidi; m <= hiMidi; m += step) {
      var f0 = midiToFreq(m);
      if (f0 < 60) continue;
      var s = 0, cnt = 0;
      for (var h = 1; h <= 8; h++) {
        var hf = f0 * h;
        if (hf > 8000) break;
        s += magAt(mag, bins, binHz, hf) / Math.pow(h, 0.6);
        cnt++;
      }
      if (cnt) s /= Math.sqrt(cnt);
      // عقوبة خفيفة للنغمات المنخفضة جدًا
      if (s > best.score) best = { midi: m, salience: s, score: s };
    }
    if (best.score < maxM * 0.05) return { midi: 0, salience: 0 };
    return { midi: best.midi, salience: Math.min(1, best.score / (maxM * 2)) };
  }

  function medianFilter(arr, w) {
    var out = new Float32Array(arr.length);
    var half = w >> 1;
    for (var i = 0; i < arr.length; i++) {
      var vals = [];
      for (var j = i - half; j <= i + half; j++) {
        if (j < 0 || j >= arr.length) continue;
        if (arr[j] > 0) vals.push(arr[j]);
      }
      if (!vals.length) { out[i] = 0; continue; }
      vals.sort(function (a, b) { return a - b; });
      out[i] = vals[vals.length >> 1];
    }
    return out;
  }

  function buildMonoNotes(pitch, sal, frameRate, frameSize) {
    var smoothed = medianFilter(pitch, 5);
    var notes = [];
    var cur = null;
    for (var f = 0; f < smoothed.length; f++) {
      var p = smoothed[f];
      var voiced = p > 0 && sal[f] > 0.05;
      var midi = voiced ? Math.round(p) : 0;
      if (cur && voiced && Math.abs(midi - cur.midi) <= 0.49) {
        cur.end = f; cur.n++;
      } else {
        if (cur) closeMono(notes, cur, frameRate, frameSize);
        cur = voiced ? { midi: midi, start: f, end: f, n: 1 } : null;
      }
    }
    if (cur) closeMono(notes, cur, frameRate, frameSize);
    return notes;
  }

  function closeMono(out, cur, frameRate, frameSize) {
    if (cur.n < 3) return;
    var start = (cur.start * HOP + frameSize / 2) / TARGET_SR;
    var end = (cur.end * HOP + frameSize * 0.85) / TARGET_SR;
    out.push({
      midi: cur.midi,
      name: midiToName(cur.midi),
      start: Math.round(start * 1000) / 1000,
      duration: Math.max(0.05, Math.round((end - start) * 1000) / 1000),
      velocity: 96
    });
  }

  /* ---------- الإيقاع ---------- */

  function estimateTempo(flux, frameRate) {
    var n = flux.length;
    if (n < 8) return { bpm: 0, confidence: 0, beats: [] };

    // إزالة المتوسط المحلي
    var env = new Float32Array(n);
    var w = Math.round(frameRate * 0.35);
    var sum = 0;
    for (var i = 0; i < n; i++) {
      var lo = Math.max(0, i - w), hi = Math.min(n - 1, i + w);
      if (i === 0) { sum = 0; for (var t = lo; t <= hi; t++) sum += flux[t]; }
      else {
        sum += flux[hi];
        if (i - w - 1 >= 0) sum -= flux[i - w - 1];
      }
      var mean = sum / (hi - lo + 1);
      env[i] = Math.max(0, flux[i] - mean);
    }
    var maxEnv = 0;
    for (var i2 = 0; i2 < n; i2++) if (env[i2] > maxEnv) maxEnv = env[i2];
    if (maxEnv <= 0) return { bpm: 0, confidence: 0, beats: [] };
    for (var i3 = 0; i3 < n; i3++) env[i3] /= maxEnv;

    var minLag = Math.max(2, Math.floor(frameRate * 60 / 220));
    var maxLag = Math.min(n - 2, Math.ceil(frameRate * 60 / 50));
    var ac = new Float32Array(maxLag + 2);
    for (var lag = minLag; lag <= maxLag; lag++) {
      var s = 0;
      for (var t2 = 0; t2 + lag < n; t2++) s += env[t2] * env[t2 + lag];
      ac[lag] = s / (n - lag);
    }
    // تطبيع
    var acMax = 0;
    for (var l2 = minLag; l2 <= maxLag; l2++) if (ac[l2] > acMax) acMax = ac[l2];
    if (acMax <= 0) return { bpm: 0, confidence: 0, beats: [] };

    function prior(bpm) {
      var o = Math.log(bpm / 120) / Math.LN2;
      return Math.exp(-0.5 * (o / 0.85) * (o / 0.85));
    }

    var bestLag = minLag, bestScore = -1;
    for (var l3 = minLag; l3 <= maxLag; l3++) {
      var bpmC = 60 * frameRate / l3;
      var sc = (ac[l3] / acMax) * prior(bpmC);
      if (sc > bestScore) { bestScore = sc; bestLag = l3; }
    }

    // معالجة أخطاء الأوكتاف: قارن مع نصف/ضعف الدورة
    var candidates = [bestLag, Math.round(bestLag / 2), bestLag * 2];
    var chosen = bestLag, chosenScore = -1;
    for (var ci = 0; ci < candidates.length; ci++) {
      var L2 = candidates[ci];
      if (L2 < minLag || L2 > maxLag) continue;
      var bpm2 = 60 * frameRate / L2;
      var sc2 = (ac[L2] / acMax) * prior(bpm2);
      if (sc2 > chosenScore) { chosenScore = sc2; chosen = L2; }
    }

    // استيفاء قطعي لتحسين الدقة
    var a = ac[chosen - 1] || 0, b = ac[chosen], c = ac[chosen + 1] || 0;
    var denom = (a - 2 * b + c);
    var delta = denom !== 0 ? 0.5 * (a - c) / denom : 0;
    if (delta > 0.5) delta = 0.5; if (delta < -0.5) delta = -0.5;
    var periodFrames = chosen + delta;
    var bpm = 60 * frameRate / periodFrames;

    // طور الضربات
    var phase = 0, bestPhaseScore = -1;
    var P = periodFrames;
    for (var ph = 0; ph < P; ph += 0.5) {
      var s2 = 0;
      for (var bt = ph; bt < n; bt += P) {
        var idx = Math.round(bt);
        if (idx < 0 || idx >= n) continue;
        s2 += env[idx];
      }
      if (s2 > bestPhaseScore) { bestPhaseScore = s2; phase = ph; }
    }
    var beats = [];
    for (var b3 = phase; b3 < n; b3 += P) beats.push(Math.round(b3 * HOP / TARGET_SR * 1000) / 1000);

    return {
      bpm: Math.round(bpm * 10) / 10,
      confidence: Math.max(0, Math.min(1, chosenScore)),
      beats: beats
    };
  }

  /* ---------- المفتاح ---------- */

  var MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function corr(x, y) {
    var n = x.length, mx = 0, my = 0;
    for (var i = 0; i < n; i++) { mx += x[i]; my += y[i]; }
    mx /= n; my /= n;
    var num = 0, dx = 0, dy = 0;
    for (var j = 0; j < n; j++) {
      var a = x[j] - mx, b = y[j] - my;
      num += a * b; dx += a * a; dy += b * b;
    }
    return (dx > 0 && dy > 0) ? num / Math.sqrt(dx * dy) : 0;
  }

  function estimateKey(chroma) {
    var total = 0;
    for (var i = 0; i < 12; i++) total += chroma[i];
    if (total <= 0) return { name: '', tonic: -1, mode: '', confidence: 0 };
    var norm = new Array(12);
    for (var j = 0; j < 12; j++) norm[j] = chroma[j] / total;

    var scores = [];
    for (var tonic = 0; tonic < 12; tonic++) {
      var maj = new Array(12), min = new Array(12);
      for (var k = 0; k < 12; k++) {
        maj[k] = MAJOR[(k - tonic + 12) % 12];
        min[k] = MINOR[(k - tonic + 12) % 12];
      }
      scores.push({ tonic: tonic, mode: 'major', score: corr(norm, maj) });
      scores.push({ tonic: tonic, mode: 'minor', score: corr(norm, min) });
    }
    scores.sort(function (a, b) { return b.score - a.score; });
    var top = scores[0], second = scores[1];
    var conf = Math.max(0, Math.min(1, (top.score - second.score) / 0.25));
    return {
      name: NOTE_NAMES[top.tonic] + (top.mode === 'major' ? ' major' : ' minor'),
      tonic: top.tonic,
      mode: top.mode,
      score: Math.round(top.score * 100) / 100,
      confidence: Math.round(conf * 100) / 100
    };
  }

  /* ---------- تصدير ---------- */

  function notesToCSV(notes) {
    var lines = ['start_sec,end_sec,note,midi,velocity'];
    for (var i = 0; i < notes.length; i++) {
      var n = notes[i];
      lines.push([
        n.start.toFixed(3),
        (n.start + n.duration).toFixed(3),
        n.name,
        n.midi,
        n.velocity
      ].join(','));
    }
    return lines.join('\n') + '\n';
  }

  function buildMidi(notes, bpm) {
    var PPQ = 480;
    var tempoUs = Math.round(60000000 / Math.max(20, bpm || 120));

    function vlq(v) {
      var out = [v & 0x7f];
      v >>= 7;
      while (v > 0) { out.unshift((v & 0x7f) | 0x80); v >>= 7; }
      return out;
    }
    function str(s) { var a = []; for (var i = 0; i < s.length; i++) a.push(s.charCodeAt(i)); return a; }

    // أحداث مرتبة بالزمن
    var events = [];
    events.push({ t: 0, order: 0, data: [0xFF, 0x51, 0x03, (tempoUs >> 16) & 0xff, (tempoUs >> 8) & 0xff, tempoUs & 0xff] });
    events.push({ t: 0, order: 0, data: [0xFF, 0x58, 0x04, 4, 2, 24, 8] });
    events.push({ t: 0, order: 0, data: [0xC0, 0x00] });

    for (var i = 0; i < notes.length; i++) {
      var n = notes[i];
      var on = Math.round(n.start * PPQ * (bpm || 120) / 60);
      var off = Math.round((n.start + Math.max(0.03, n.duration)) * PPQ * (bpm || 120) / 60);
      var vel = Math.max(1, Math.min(127, n.velocity || 90));
      events.push({ t: on, order: 1, data: [0x90, n.midi & 0x7f, vel] });
      events.push({ t: off, order: 0, data: [0x80, n.midi & 0x7f, 0x40] });
    }
    events.sort(function (a, b) { return a.t - b.t || a.order - b.order; });

    var track = [];
    var last = 0;
    for (var e = 0; e < events.length; e++) {
      var ev = events[e];
      var delta = ev.t - last;
      last = ev.t;
      track = track.concat(vlq(Math.max(0, delta)), ev.data);
    }
    track = track.concat([0x00, 0xFF, 0x2F, 0x00]);

    var header = [0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, (PPQ >> 8) & 0xff, PPQ & 0xff];
    var len = track.length;
    var trackHeader = [0x4D, 0x54, 0x72, 0x6B, (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff];
    return new Uint8Array(header.concat(trackHeader, track));
  }

  var api = {
    analyze: analyze,
    mixToMono: mixToMono,
    resample: resample,
    midiToName: midiToName,
    freqToMidi: freqToMidi,
    midiToFreq: midiToFreq,
    notesToCSV: notesToCSV,
    buildMidi: buildMidi,
    NOTE_NAMES: NOTE_NAMES,
    TARGET_SR: TARGET_SR
  };

  global.LegeNote = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
