/* Lege Note — واجهة الاستخدام */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    audioBuffer: null,
    fileName: '',
    result: null,
    mode: 'poly',
    playing: false,
    source: null,
    startedAt: 0,
    offset: 0,
    zoom: 4,
    worker: null,
    analyzing: false,
    recorder: null,
    recChunks: [],
    recTimer: null,
    recStarted: 0
  };

  var ctx = null;
  function audioCtx() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  /* ---------- أدوات واجهة ---------- */

  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('toast');
    el.textContent = msg;
    setHidden(el, false);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { setHidden(el, true); }, ms || 3200);
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var m = Math.floor(sec / 60);
    var s = Math.floor(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function setHidden(el, on) {
    if (!el) return;
    el.hidden = !!on;
    el.style.display = on ? 'none' : '';
  }

  function showProgress(on, text, value) {
    setHidden($('progressWrap'), !on);
    if (text) $('progressText').textContent = text;
    if (typeof value === 'number') $('progressBar').style.width = Math.round(value * 100) + '%';
  }

  /* ---------- تحليل ---------- */

  function ensureWorker() {
    if (state.worker) return state.worker;
    state.worker = new Worker('worker.js');
    state.worker.onmessage = function (e) {
      var d = e.data;
      if (d.type === 'progress') {
        showProgress(true, 'بيحلّل… ' + Math.round(d.value * 100) + '%', Math.max(0.03, d.value));
      } else if (d.type === 'done') {
        finishAnalysis(d.result);
      } else if (d.type === 'error') {
        state.analyzing = false;
        showProgress(false);
        toast('حصلت مشكلة في التحليل: ' + d.message, 5000);
      }
    };
    state.worker.onerror = function (err) {
      state.analyzing = false;
      showProgress(false);
      toast('التحليل وقع: ' + (err.message || 'خطأ غير معروف'), 5000);
    };
    return state.worker;
  }

  function analyzeBuffer(buffer, name) {
    if (state.analyzing) { toast('استنى التحليل اللي شغال يخلص'); return; }
    state.audioBuffer = buffer;
    state.fileName = name || 'تسجيل';
    stopPlayback();
    state.analyzing = true;
    showProgress(true, 'بيفك الملف…', 0.02);

    var chans = [];
    for (var c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
    var mono = LegeNote.mixToMono(chans);

    var w = ensureWorker();
    w.postMessage({
      type: 'analyze',
      samples: mono,
      sampleRate: buffer.sampleRate,
      mode: state.mode
    }, [mono.buffer]);

    $('trackName').textContent = state.fileName;
    $('durTime').textContent = fmtTime(buffer.duration);
    setHidden($('playerCard'), false);
  }

  function finishAnalysis(result) {
    state.analyzing = false;
    state.result = result;
    showProgress(false);

    var bpmEl = $('bpmValue');
    bpmEl.textContent = result.bpm ? Math.round(result.bpm * 10) / 10 : '—';
    bpmEl.classList.toggle('empty', !result.bpm);
    $('bpmSub').textContent = result.bpm
      ? (result.bpmConfidence > 0.35 ? 'إيقاع واضح' : 'الإيقاع مش واضح قوي — ممكن يكون نصه أو ضعفه')
      : 'مقدرتش أطلع إيقاع';

    var keyNames = {
      'C major': 'دو كبير', 'C# major': 'دو# كبير', 'D major': 'ري كبير', 'D# major': 'ري# كبير',
      'E major': 'مي كبير', 'F major': 'فا كبير', 'F# major': 'فا# كبير', 'G major': 'صول كبير',
      'G# major': 'صول# كبير', 'A major': 'لا كبير', 'A# major': 'لا# كبير', 'B major': 'سي كبير',
      'C minor': 'دو صغير', 'C# minor': 'دو# صغير', 'D minor': 'ري صغير', 'D# minor': 'ري# صغير',
      'E minor': 'مي صغير', 'F minor': 'فا صغير', 'F# minor': 'فا# صغير', 'G minor': 'صول صغير',
      'G# minor': 'صول# صغير', 'A minor': 'لا صغير', 'A# minor': 'لا# صغير', 'B minor': 'سي صغير'
    };
    $('keyValue').textContent = result.key.name ? (keyNames[result.key.name] || result.key.name) : '—';
    $('keySub').textContent = result.key.name
      ? result.key.name + (result.key.confidence > 0.5 ? ' · واضح' : ' · تقريبي')
      : '';

    var notes = result.notes || [];
    var pitches = {};
    for (var i = 0; i < notes.length; i++) pitches[notes[i].midi] = 1;

    $('statNotes').textContent = notes.length;
    $('statPitches').textContent = Object.keys(pitches).length;
    $('statLen').textContent = fmtTime(result.duration);
    setHidden($('statsRow'), false);

    renderNotesList(notes);
    setHidden($('notesCard'), notes.length === 0);
    $('notesCount').textContent = notes.length + ' نوتة';

    $('csvBtn').disabled = !notes.length;
    $('midiBtn').disabled = !notes.length;
    $('synthBtn').disabled = !notes.length;

    state.offset = 0;
    drawRoll();

    if (!notes.length) {
      toast('مفيش نوتات واضحة في الملف ده. جرّب «لحن واحد» لو التسجيل صوت واحد.');
    } else if (result.truncated) {
      toast('الملف أطول من ٥ دقايق — حلّلت أول ٥ دقايق بس', 4200);
    }
  }

  /* ---------- قائمة النوتات ---------- */

  function renderNotesList(notes) {
    var html = '';
    var limit = Math.min(notes.length, 300);
    for (var i = 0; i < limit; i++) {
      var n = notes[i];
      html += '<div class="note-row"><b>' + n.name + '</b><span>' + n.start.toFixed(2) + 's</span><span>' + n.duration.toFixed(2) + 's</span></div>';
    }
    $('notesList').innerHTML = html;
  }

  /* ---------- بيانو رول ---------- */

  var roll = { canvas: null, ctx: null, w: 0, h: 0, dpr: 1 };

  function setupCanvas() {
    var c = $('roll');
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    var w = c.clientWidth || 360;
    var h = c.clientHeight || 260;
    if (roll.canvas === c && roll.w === w && roll.h === h && roll.dpr === dpr) return;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    roll.canvas = c;
    roll.ctx = c.getContext('2d');
    roll.w = w; roll.h = h; roll.dpr = dpr;
    roll.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function pitchRange(notes) {
    if (!notes.length) return { lo: 48, hi: 72 };
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < notes.length; i++) {
      if (notes[i].midi < lo) lo = notes[i].midi;
      if (notes[i].midi > hi) hi = notes[i].midi;
    }
    lo -= 2; hi += 2;
    if (hi - lo < 24) {
      var mid = (hi + lo) / 2;
      lo = Math.round(mid - 12); hi = Math.round(mid + 12);
    }
    return { lo: lo, hi: hi };
  }

  function currentTime() {
    if (!state.audioBuffer) return 0;
    if (state.playing) {
      var t = audioCtx().currentTime - state.startedAt;
      return Math.min(state.audioBuffer.duration, Math.max(0, t));
    }
    return state.offset;
  }

  function drawRoll() {
    var c = $('roll');
    if (!c || c.hidden) return;
    setupCanvas();
    var g = roll.ctx, W = roll.w, H = roll.h;
    if (!g) return;

    g.clearRect(0, 0, W, H);
    g.fillStyle = '#07070b';
    g.fillRect(0, 0, W, H);

    var dur = state.audioBuffer ? state.audioBuffer.duration : 0;
    if (!dur) return;

    var notes = (state.result && state.result.notes) || [];
    var now = currentTime();
    var t0, t1;
    if (state.zoom === 'fit') { t0 = 0; t1 = Math.max(dur, 1); }
    else {
      var win = Number(state.zoom);
      t0 = Math.max(0, now - win * 0.3);
      t1 = t0 + win;
      if (t1 > dur) { t1 = dur; t0 = Math.max(0, t1 - win); }
    }
    var span = Math.max(0.2, t1 - t0);
    var xOf = function (t) { return ((t - t0) / span) * W; };

    var pr = pitchRange(notes);
    var rowH = H / (pr.hi - pr.lo + 1);
    var yOf = function (midi) { return H - (midi - pr.lo + 1) * rowH; };

    // خطوط النغمات
    for (var m = pr.lo; m <= pr.hi; m++) {
      var y = yOf(m);
      var isC = ((m % 12) + 12) % 12 === 0;
      g.fillStyle = isC ? 'rgba(255,255,255,0.055)' : (m % 2 === 0 ? 'rgba(255,255,255,0.018)' : 'rgba(255,255,255,0)');
      if (isC) {
        g.fillRect(0, y, W, Math.max(1, rowH));
        g.fillStyle = 'rgba(160,170,190,0.55)';
        g.font = '9px -apple-system, system-ui, sans-serif';
        g.textAlign = 'left';
        g.fillText(LegeNote.midiToName(m), 4, y + rowH * 0.8);
      } else {
        g.fillRect(0, y, W, 1);
      }
    }

    // شبكة الإيقاع
    var bpm = (state.result && state.result.bpm) || 0;
    if (bpm > 0) {
      var beat = 60 / bpm;
      var firstBeat = Math.ceil(t0 / beat) * beat;
      for (var bt = firstBeat; bt <= t1; bt += beat) {
        var x = xOf(bt);
        var barIdx = Math.round(bt / beat);
        var isBar = barIdx % 4 === 0;
        g.fillStyle = isBar ? 'rgba(110,231,255,0.20)' : 'rgba(255,255,255,0.06)';
        g.fillRect(x, 0, 1, H);
      }
    }

    // النوتات
    for (var i = 0; i < notes.length; i++) {
      var n = notes[i];
      var s = n.start, e = n.start + n.duration;
      if (e < t0 || s > t1) continue;
      var x0 = Math.max(0, xOf(s));
      var x1 = Math.min(W, xOf(e));
      var w = Math.max(2.5, x1 - x0);
      var ny = yOf(n.midi);
      var pc = ((n.midi % 12) + 12) % 12;
      var hue = (pc * 30 + 190) % 360;
      var alpha = 0.45 + 0.5 * Math.min(1, n.velocity / 127);
      g.fillStyle = 'hsla(' + hue + ', 85%, 66%, ' + alpha.toFixed(2) + ')';
      var h2 = Math.max(3, rowH - 1.2);
      var r = Math.min(3.5, h2 / 2);
      roundRect(g, x0, ny + 0.6, w, h2, r);
      g.fill();
    }

    // مؤشر التشغيل
    if (now >= t0 && now <= t1) {
      var px = xOf(now);
      g.fillStyle = 'rgba(110,231,255,0.9)';
      g.fillRect(px - 1, 0, 2, H);
      g.fillStyle = 'rgba(110,231,255,0.18)';
      g.fillRect(px - 6, 0, 12, H);
    }
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.lineTo(x + w - r, y);
    g.quadraticCurveTo(x + w, y, x + w, y + r);
    g.lineTo(x + w, y + h - r);
    g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    g.lineTo(x + r, y + h);
    g.quadraticCurveTo(x, y + h, x, y + h - r);
    g.lineTo(x, y + r);
    g.quadraticCurveTo(x, y, x + r, y);
    g.closePath();
  }

  /* ---------- تشغيل ---------- */

  function setPlayIcon(playing) {
    var svg = $('playIcon');
    svg.innerHTML = playing
      ? '<rect x="7" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor"/>'
      : '<path d="M8 5l11 7-11 7z" fill="currentColor"/>';
  }

  function play() {
    if (!state.audioBuffer) return;
    if (state.playing) return;
    var ac = audioCtx();
    var src = ac.createBufferSource();
    src.buffer = state.audioBuffer;
    src.connect(ac.destination);
    if (state.offset >= state.audioBuffer.duration - 0.02) state.offset = 0;
    src.start(0, state.offset);
    state.source = src;
    state.startedAt = ac.currentTime - state.offset;
    state.playing = true;
    setPlayIcon(true);
    src.onended = function () {
      if (state.playing && currentTime() >= state.audioBuffer.duration - 0.05) {
        stopPlayback(true);
      }
    };
    loop();
  }

  function stopPlayback(atEnd) {
    if (state.source) {
      try { state.source.onended = null; state.source.stop(); } catch (e) {}
      state.source = null;
    }
    if (state.playing) state.offset = atEnd ? 0 : currentTime();
    state.playing = false;
    setPlayIcon(false);
    updateTimeLabel();
  }

  var raf = 0;
  function loop() {
    cancelAnimationFrame(raf);
    var tick = function () {
      if (!state.playing) { drawRoll(); return; }
      var t = currentTime();
      if (t >= state.audioBuffer.duration - 0.02) {
        stopPlayback(true);
        drawRoll();
        return;
      }
      updateTimeLabel();
      drawRoll();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function updateTimeLabel() {
    var t = currentTime();
    $('curTime').textContent = fmtTime(t);
    if (state.audioBuffer) {
      $('seek').value = String(Math.round((t / state.audioBuffer.duration) * 1000));
    }
  }

  /* ---------- المثال ---------- */

  function buildDemo() {
    var sr = 44100;
    var bpm = 96;
    var beat = 60 / bpm;
    var bars = 4;
    var total = beat * 4 * bars + 0.6;
    var buf = audioCtx().createBuffer(1, Math.ceil(total * sr), sr);
    var data = buf.getChannelData(0);

    function addNote(midi, start, dur, amp) {
      var f0 = 440 * Math.pow(2, (midi - 69) / 12);
      var i0 = Math.floor(start * sr);
      var n = Math.floor(dur * sr);
      for (var i = 0; i < n; i++) {
        var t = i / sr;
        var env = Math.min(1, t / 0.008) * Math.min(1, Math.max(0, (dur - t) / 0.06)) * Math.exp(-t / (0.6 + dur * 0.4));
        var s = 0;
        for (var h = 1; h <= 6; h++) {
          var f = f0 * h * (1 + 0.0004 * h * h);
          if (f > sr / 2 - 200) break;
          s += Math.sin(2 * Math.PI * f * t) / Math.pow(h, 1.25);
        }
        var idx = i0 + i;
        if (idx < data.length) data[idx] += s * env * amp;
      }
    }

    // ميلودي (كوردات + لحن) على ٩٦
    var chords = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]];
    var melody = [72, 74, 76, 79, 76, 74, 72, 71, 69, 72, 74, 76, 74, 72, 69, 67];
    var step = beat; // كورد كل ضربة
    for (var b = 0; b < bars; b++) {
      for (var v = 0; v < 3; v++) addNote(chords[b][v], b * beat * 4, beat * 3.4, 0.28);
      for (var q = 0; q < 4; q++) addNote(melody[b * 4 + q], b * beat * 4 + q * beat, beat * 0.9, 0.5);
    }
    var peak = 0;
    for (var i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    if (peak > 0) for (var j = 0; j < data.length; j++) data[j] = data[j] / peak * 0.88;
    return buf;
  }

  /* ---------- تصدير ---------- */

  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  function baseName() {
    return (state.fileName || 'lege-note').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
  }

  /* ---------- التسجيل ---------- */

  function startRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('المتصفح ده مش بيسمح بالتسجيل');
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var mime = '';
      if (window.MediaRecorder) {
        var types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
        for (var i = 0; i < types.length; i++) {
          if (MediaRecorder.isTypeSupported(types[i])) { mime = types[i]; break; }
        }
      }
      var rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      state.recorder = rec;
      state.recChunks = [];
      rec.ondataavailable = function (e) { if (e.data && e.data.size) state.recChunks.push(e.data); };
      rec.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        clearInterval(state.recTimer);
        $('recBtn').classList.remove('recording');
        $('recLabel').textContent = 'سجّل';
        var blob = new Blob(state.recChunks, { type: state.recChunks[0] ? state.recChunks[0].type : 'audio/webm' });
        if (!blob.size) { toast('التسجيل طلع فاضي'); return; }
        decodeBlob(blob, 'تسجيل ' + new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }));
      };
      rec.start();
      state.recStarted = Date.now();
      $('recBtn').classList.add('recording');
      state.recTimer = setInterval(function () {
        var s = Math.floor((Date.now() - state.recStarted) / 1000);
        $('recLabel').textContent = 'وقّف (' + s + 'ث)';
      }, 250);
    }).catch(function (err) {
      toast('مش قادر أوصل للمايك: ' + (err && err.name === 'NotAllowedError' ? 'لازم تسمح بالمايك' : err.message), 4200);
    });
  }

  function stopRecording() {
    if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
  }

  function decodeBlob(blob, name) {
    showProgress(true, 'بيفك الملف…', 0.05);
    blob.arrayBuffer().then(function (ab) {
      return audioCtx().decodeAudioData(ab);
    }).then(function (buf) {
      analyzeBuffer(buf, name);
    }).catch(function (err) {
      showProgress(false);
      toast('الملف ده مش مقروء عند المتصفح. جرّب MP3 أو WAV أو M4A.', 4200);
      console.warn(err);
    });
  }

  /* ---------- الأحداث ---------- */

  function bind() {
    $('pickBtn').addEventListener('click', function () { $('fileInput').click(); });

    $('fileInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      decodeBlob(f, f.name);
      e.target.value = '';
    });

    $('demoBtn').addEventListener('click', function () {
      var buf = buildDemo();
      analyzeBuffer(buf, 'مثال: ميلودي ٩٦ BPM');
    });

    $('recBtn').addEventListener('click', function () {
      if (state.recorder && state.recorder.state === 'recording') stopRecording();
      else startRecording();
    });

    document.querySelectorAll('.seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        var mode = b.getAttribute('data-mode');
        if (mode === state.mode) return;
        state.mode = mode;
        document.querySelectorAll('.seg-btn').forEach(function (x) { x.classList.toggle('active', x === b); });
        $('modeHint').textContent = mode === 'poly'
          ? 'متعدد الأصوات: بيطلع كذا نوتة مع بعض (كوردات). تقريبي.'
          : 'لحن واحد: أدق حاجة للحن أو الغناء لوحده. مش مناسب للكوردات.';
        if (state.audioBuffer) analyzeBuffer(state.audioBuffer, state.fileName);
      });
    });

    $('playBtn').addEventListener('click', function () {
      if (state.playing) stopPlayback(); else play();
    });

    $('seek').addEventListener('input', function (e) {
      if (!state.audioBuffer) return;
      var t = (Number(e.target.value) / 1000) * state.audioBuffer.duration;
      state.offset = t;
      if (state.playing) {
        state.source.onended = null;
        try { state.source.stop(); } catch (err) {}
        state.source = null;
        state.playing = false;
        play();
      } else {
        updateTimeLabel();
        drawRoll();
      }
    });

    document.querySelectorAll('.mini[data-zoom]').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('.mini[data-zoom]').forEach(function (x) { x.classList.toggle('active', x === b); });
        var z = b.getAttribute('data-zoom');
        state.zoom = z === 'fit' ? 'fit' : Number(z);
        drawRoll();
      });
    });

    $('csvBtn').addEventListener('click', function () {
      if (!state.result) return;
      var csv = LegeNote.notesToCSV(state.result.notes);
      download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), baseName() + '-notes.csv');
      toast('نزل ملف CSV');
    });

    $('midiBtn').addEventListener('click', function () {
      if (!state.result) return;
      var bytes = LegeNote.buildMidi(state.result.notes, state.result.bpm || 120);
      download(new Blob([bytes], { type: 'audio/midi' }), baseName() + '.mid');
      toast('نزل ملف MIDI');
    });

    $('synthBtn').addEventListener('click', function () {
      if (!state.result || !state.result.notes.length) return;
      playNotesPreview(state.result.notes, state.result.bpm || 120);
    });

    // لمس البيانو رول للتنقل
    var c = $('roll');
    var seekFromEvent = function (e) {
      if (!state.audioBuffer) return;
      var rect = c.getBoundingClientRect();
      var x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
      var frac = Math.max(0, Math.min(1, x / rect.width));
      var dur = state.audioBuffer.duration;
      var t;
      if (state.zoom === 'fit') t = frac * dur;
      else {
        var now = currentTime();
        var win = Number(state.zoom);
        var t0 = Math.max(0, now - win * 0.3);
        var t1 = t0 + win;
        if (t1 > dur) { t1 = dur; t0 = Math.max(0, t1 - win); }
        t = t0 + frac * (t1 - t0);
      }
      state.offset = Math.max(0, Math.min(dur - 0.01, t));
      if (state.playing) {
        state.source.onended = null;
        try { state.source.stop(); } catch (err) {}
        state.source = null;
        state.playing = false;
        play();
      } else { updateTimeLabel(); drawRoll(); }
    };
    c.addEventListener('pointerdown', seekFromEvent);
    c.addEventListener('pointermove', function (e) { if (e.buttons === 1) seekFromEvent(e); });

    window.addEventListener('resize', function () { drawRoll(); });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden && state.playing) stopPlayback();
    });
  }

  function playNotesPreview(notes, bpm) {
    var ac = audioCtx();
    var now = ac.currentTime + 0.08;
    var gain = ac.createGain();
    gain.gain.value = 0.22;
    gain.connect(ac.destination);
    var played = 0;
    for (var i = 0; i < notes.length && i < 400; i++) {
      var n = notes[i];
      var osc = ac.createOscillator();
      var g = ac.createGain();
      osc.type = 'triangle';
      osc.frequency.value = LegeNote.midiToFreq(n.midi);
      var t0 = now + n.start;
      var t1 = t0 + Math.max(0.08, n.duration);
      var amp = Math.max(0.05, Math.min(0.5, n.velocity / 127 * 0.45));
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t1);
      osc.connect(g); g.connect(gain);
      osc.start(t0); osc.stop(t1 + 0.02);
      played++;
    }
    toast('بيشغّل ' + played + ' نوتة مكتشفة');
  }

  /* ---------- بدء ---------- */

  function init() {
    bind();
    $('bpmValue').classList.add('empty');
    drawRoll();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').then(function () {
        $('offlineChip').textContent = 'أوفلاين جاهز';
      }).catch(function () {
        $('offlineChip').textContent = 'أوفلاين مش متاح';
      });
    } else {
      $('offlineChip').textContent = 'أوفلاين مش متاح';
    }

    // لوجو تثبيت اختياري على الشاشة الرئيسية
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
    });

    // ?demo=1 يشغّل المثال تلقائيًا (مفيد للتجربة السريعة)
    if (/[?&]demo=1/.test(location.search)) {
      setTimeout(function () { $('demoBtn').click(); }, 150);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
