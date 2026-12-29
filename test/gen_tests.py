#!/usr/bin/env python3
"""Generate test audio files with known notes + BPM, plus ground-truth JSON."""
import json, os, math
import numpy as np

SR = 44100
OUT = os.path.dirname(os.path.abspath(__file__))

NOTE_OFFSETS = {'C':0,'C#':1,'D':2,'D#':3,'E':4,'F':5,'F#':6,'G':7,'G#':8,'A':9,'A#':10,'B':11}

def midi_of(name):
    # e.g. C4 -> 60
    pitch = name[:-1]
    octave = int(name[-1])
    return 12 * (octave + 1) + NOTE_OFFSETS[pitch]

def freq(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)

def piano_note(midi, dur, amp=0.5):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f0 = freq(midi)
    sig = np.zeros(n)
    for h in range(1, 11):
        fh = f0 * h * math.sqrt(1 + 0.0004 * h * h)  # slight inharmonicity
        if fh > SR / 2 - 100:
            break
        a = 1.0 / (h ** 1.25)
        decay = 0.45 + 0.12 * h
        sig += a * np.sin(2 * math.pi * fh * t + (h * 1.7)) * np.exp(-t / decay)
    # envelope
    attack = np.minimum(1.0, t / 0.006)
    release = np.minimum(1.0, np.maximum(0.0, (dur - t) / 0.05))
    sig *= attack * release * amp
    return sig

def kick(dur=0.18, amp=0.9):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = 120 * np.exp(-t / 0.03) + 45
    phase = 2 * math.pi * np.cumsum(f) / SR
    return amp * np.sin(phase) * np.exp(-t / 0.08)

def hat(dur=0.05, amp=0.12):
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(7)
    return amp * rng.standard_normal(n) * np.exp(-t / 0.012)

def render(total_dur, events, drums=None):
    buf = np.zeros(int(total_dur * SR) + SR)
    for start, sig in events:
        i = int(start * SR)
        buf[i:i + len(sig)] += sig
    if drums:
        for start, sig in drums:
            i = int(start * SR)
            buf[i:i + len(sig)] += sig
    peak = np.max(np.abs(buf))
    if peak > 0:
        buf = buf / peak * 0.89
    return buf

def write_wav(path, data):
    data16 = np.int16(np.clip(data, -1, 1) * 32767)
    with open(path, 'wb') as f:
        f.write(b'RIFF')
        f.write((36 + len(data16) * 2).to_bytes(4, 'little'))
        f.write(b'WAVEfmt ')
        f.write((16).to_bytes(4, 'little'))
        f.write((1).to_bytes(2, 'little'))
        f.write((1).to_bytes(2, 'little'))
        f.write(SR.to_bytes(4, 'little'))
        f.write((SR * 2).to_bytes(4, 'little'))
        f.write((2).to_bytes(2, 'little'))
        f.write((16).to_bytes(2, 'little'))
        f.write(b'data')
        f.write((len(data16) * 2).to_bytes(4, 'little'))
        f.write(data16.tobytes())

def make_case(name, bpm, note_list, with_drums=False, note_dur=None, amp=0.5):
    """note_list: [(start_sec, note_name_or_None)] ; note sounds until next onset or note_dur."""
    events = []
    truth = []
    for idx, (start, nm) in enumerate(note_list):
        if nm is None:
            continue
        if note_dur is not None:
            dur = note_dur
        elif idx + 1 < len(note_list):
            dur = max(0.08, note_list[idx + 1][0] - start) * 0.92
        else:
            dur = 60.0 / bpm
        midi = midi_of(nm)
        events.append((start, piano_note(midi, dur, amp)))
        truth.append({'start': round(start, 3), 'dur': round(dur, 3), 'midi': midi, 'name': nm})
    drums = None
    if with_drums:
        beat = 60.0 / bpm
        drums = []
        t = 0.0
        total_beats = int(max(e[0] for e in note_list) / beat) + 1
        for b in range(total_beats):
            t = b * beat
            drums.append((t, kick()))
            drums.append((t + beat / 2, hat()))
    total = max(e[0] for e in note_list) + (note_dur or 60.0 / bpm) + 1.0
    audio = render(total, events, drums)
    path = os.path.join(OUT, name + '.wav')
    write_wav(path, audio)
    meta = {'file': name + '.wav', 'bpm': bpm, 'notes': truth, 'drums': bool(with_drums),
            'duration': round(len(audio) / SR, 3)}
    with open(os.path.join(OUT, name + '.json'), 'w') as f:
        json.dump(meta, f, indent=1)
    print('wrote', path, 'notes', len(truth), 'dur', meta['duration'])
    return meta

# A: C major scale melody, 120 BPM quarter notes, 8 notes
bpm = 120
beat = 60.0 / bpm
seq = ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5']
make_case('mono_scale_120', bpm, [(i * beat, n) for i, n in enumerate(seq)], note_dur=beat * 0.9)

# B: chords + kick, 100 BPM
bpm = 100
beat = 60.0 / bpm
chords = [['C4', 'E4', 'G4'], ['F4', 'A4', 'C5'], ['G4', 'B4', 'D5'], ['C4', 'E4', 'G4']]
note_list = []
for i, ch in enumerate(chords):
    for j, n in enumerate(ch):
        note_list.append((i * beat, n))
note_list.sort()
make_case('poly_chords_100', bpm, note_list, with_drums=True, note_dur=beat * 0.85)

# C: fast melody 140 BPM eighth notes, 16 notes (A minor phrase)
bpm = 140
eighth = 60.0 / bpm / 2
seq = ['A4', 'C5', 'E5', 'C5', 'A4', 'G4', 'E4', 'G4',
       'F4', 'A4', 'C5', 'A4', 'E4', 'G4', 'B4', 'D5']
make_case('mono_fast_140', bpm, [(i * eighth, n) for i, n in enumerate(seq)], note_dur=eighth * 0.9)
