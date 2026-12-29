/* Lege Note — عامل التحليل في الخلفية */
importScripts('analysis.js');

self.onmessage = function (e) {
  var d = e.data || {};
  if (d.type !== 'analyze') return;
  try {
    var res = LegeNote.analyze(d.samples, d.sampleRate, {
      mode: d.mode,
      onProgress: function (p) { self.postMessage({ type: 'progress', value: p }); }
    });
    self.postMessage({ type: 'done', result: res });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
  }
};
