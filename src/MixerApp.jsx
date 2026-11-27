import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Tone from 'tone';
import {
  Play,
  Pause,
  Square,
  Upload,
  Volume2,
  VolumeX,
  Loader2,
  Disc3,
  Download,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';

const API_BASE = 'http://localhost:8000';
const API_URL = `${API_BASE}/process`;

const GENRES = [
  { id: 'rock', label: 'Rock' },
  { id: 'hiphop', label: 'Hip-Hop' },
  { id: 'funk', label: 'Funk' },
];

const STEM_KEYS = ['vocals', 'other', 'bass'];

const INITIAL_CHANNELS = {
  vocals: { label: 'Original Vocals', volume: 0, muted: true, group: 'stem' },
  other: { label: 'Original Instruments', volume: -1, muted: true, group: 'stem' },
  bass: { label: 'Original Bass', volume: -1, muted: true, group: 'stem' },
  melody: { label: 'Transcribed Piano MIDI', volume: -3, muted: false, group: 'synth' },
  kick: { label: 'AI Kick', volume: 0, muted: false, group: 'synth' },
  snare: { label: 'AI Snare', volume: -1, muted: false, group: 'synth' },
  hat: { label: 'AI Hi-Hat', volume: -4, muted: false, group: 'synth' },
  clap: { label: 'AI Clap', volume: -2, muted: false, group: 'synth' },
};

const DRUM_LANES = [
  { key: 'hat', label: 'Hi-Hat (42)', pitch: 42 },
  { key: 'clap', label: 'Clap (39)', pitch: 39 },
  { key: 'snare', label: 'Snare (38)', pitch: 38 },
  { key: 'kick', label: 'Kick (36)', pitch: 36 },
];

const RULER_WIDTH = 98;
const CANVAS_HEIGHT = 460;
const HEADER_HEIGHT = 28;
const DRUM_AREA_HEIGHT = 176;
const MIN_ZOOM = 1;
const MAX_ZOOM = 16;

function resolveStemUrl(url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  return `${API_BASE}${url.startsWith('/') ? url : `/${url}`}`;
}

function formatTime(seconds) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

function formatDb(value) {
  const num = Number(value);
  return `${num > 0 ? '+' : ''}${num.toFixed(1)} dB`;
}

function resolveDrumKey(note) {
  if (note.instrument) {
    const inst = String(note.instrument).toLowerCase();
    if (inst.includes('kick')) return 'kick';
    if (inst.includes('clap')) return 'clap';
    if (inst.includes('snare')) return 'snare';
    if (inst.includes('hat')) return 'hat';
  }
  if (note.pitch === 36) return 'kick';
  if (note.pitch === 39) return 'clap';
  if (note.pitch === 38) return 'snare';
  return 'hat';
}


function audioBufferToWavBlob(audioBuffer) {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const numFrames = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  const channelData = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channelData.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channelData[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export default function MixerApp() {
  const [selectedFile, setSelectedFile] = useState(null);
  const [genre, setGenre] = useState('rock');
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState('');

  const [bpm, setBpm] = useState(120);
  const [melodyNotes, setMelodyNotes] = useState([]);
  const [drumNotes, setDrumNotes] = useState([]);
  const [stemDuration, setStemDuration] = useState(0);
  const [stemsReady, setStemsReady] = useState(false);
  const [hasTrack, setHasTrack] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadTime, setPlayheadTime] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [hoveredSlot, setHoveredSlot] = useState(null);
  const [channels, setChannels] = useState(INITIAL_CHANNELS);

  const rulerCanvasRef = useRef(null);
  const canvasRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const audioRef = useRef(null);
  const channelsRef = useRef(channels);
  const rafRef = useRef(null);

  useEffect(() => {
    channelsRef.current = channels;
  }, [channels]);

  const isRemixMode =
    channels.melody.muted &&
    !channels.vocals.muted &&
    !channels.other.muted &&
    !channels.bass.muted;

  const totalDuration = useMemo(() => {
    const maxMelody = melodyNotes.reduce((max, n) => Math.max(max, n.end || 0), 0);
    const maxDrum = drumNotes.reduce((max, n) => Math.max(max, n.end || 0), 0);
    return Math.max(8, maxMelody, maxDrum, stemDuration);
  }, [melodyNotes, drumNotes, stemDuration]);

  const stepDuration = useMemo(() => 60 / ((bpm || 120) * 4), [bpm]);

  const channelCounts = useMemo(() => {
    const counts = { melody: melodyNotes.length, kick: 0, snare: 0, hat: 0, clap: 0 };
    for (const note of drumNotes) {
      const key = resolveDrumKey(note);
      counts[key] += 1;
    }
    return counts;
  }, [melodyNotes, drumNotes]);

  const ensureAudioEngine = useCallback(() => {
    if (audioRef.current) return audioRef.current;

    const current = channelsRef.current;
    const vocalsChannel = new Tone.Channel({
      volume: current.vocals.volume,
      mute: current.vocals.muted,
    }).toDestination();
    const otherChannel = new Tone.Channel({
      volume: current.other.volume,
      mute: current.other.muted,
    }).toDestination();
    const bassChannel = new Tone.Channel({
      volume: current.bass.volume,
      mute: current.bass.muted,
    }).toDestination();
    const melodyChannel = new Tone.Channel({
      volume: current.melody.volume,
      mute: current.melody.muted,
    }).toDestination();
    const kickChannel = new Tone.Channel({
      volume: current.kick.volume,
      mute: current.kick.muted,
    }).toDestination();
    const snareChannel = new Tone.Channel({
      volume: current.snare.volume,
      mute: current.snare.muted,
    }).toDestination();
    const hatChannel = new Tone.Channel({
      volume: current.hat.volume,
      mute: current.hat.muted,
    }).toDestination();
    const clapChannel = new Tone.Channel({
      volume: current.clap.volume,
      mute: current.clap.muted,
    }).toDestination();

    const melodySynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.015, decay: 0.25, sustain: 0.35, release: 0.5 },
    }).connect(melodyChannel);

    const kickSynth = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 6,
      oscillator: { type: 'sine' },
      envelope: { attack: 0.001, decay: 0.32, sustain: 0.01, release: 0.3 },
    }).connect(kickChannel);

    const snareSynth = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.002, decay: 0.15, sustain: 0, release: 0.06 },
    }).connect(snareChannel);

    const hatSynth = new Tone.MetalSynth({
      envelope: { attack: 0.001, decay: 0.07, release: 0.02 },
      harmonicity: 5.1,
      modulationIndex: 32,
      resonance: 4200,
      octaves: 1.5,
    }).connect(hatChannel);

    const clapFilter = new Tone.Filter({
      type: 'bandpass',
      frequency: 1200,
      Q: 1.4,
    }).connect(clapChannel);

    const clapSynth = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.001, decay: 0.19, sustain: 0, release: 0.08 },
    }).connect(clapFilter);

    audioRef.current = {
      channels: {
        vocals: vocalsChannel,
        other: otherChannel,
        bass: bassChannel,
        melody: melodyChannel,
        kick: kickChannel,
        snare: snareChannel,
        hat: hatChannel,
        clap: clapChannel,
      },
      synths: {
        melody: melodySynth,
        kick: kickSynth,
        snare: snareSynth,
        hat: hatSynth,
        clap: clapSynth,
      },
      filters: {
        clap: clapFilter,
      },
      players: {},
    };
    return audioRef.current;
  }, []);

  const triggerDrumHit = useCallback((engine, drumKey, time, vel) => {
    if (drumKey === 'kick') {
      engine.synths.kick.triggerAttackRelease('C1', '8n', time, vel);
    } else if (drumKey === 'snare') {
      engine.synths.snare.triggerAttackRelease('16n', time, vel);
    } else if (drumKey === 'clap') {
      engine.synths.clap.triggerAttackRelease('16n', time, vel);
    } else {
      engine.synths.hat.triggerAttackRelease(300, '32n', time, vel * 0.7);
    }
  }, []);

  const loadStemPlayers = useCallback(
    async (stems) => {
      const engine = ensureAudioEngine();
      Object.values(engine.players).forEach((player) => {
        player.unsync();
        player.dispose();
      });
      engine.players = {};
      setStemsReady(false);

      if (!stems) return 0;

      const loadedDurations = await Promise.all(
        STEM_KEYS.map(async (stemKey) => {
          const fullUrl = resolveStemUrl(stems[stemKey]);
          if (!fullUrl) return 0;
          const player = new Tone.Player().connect(engine.channels[stemKey]);
          await player.load(fullUrl);
          player.sync().start(0);
          engine.players[stemKey] = player;
          return player.buffer?.duration || 0;
        })
      );

      const maxStemDur = Math.max(0, ...loadedDurations);
      setStemsReady(Object.keys(engine.players).length > 0);
      return maxStemDur;
    },
    [ensureAudioEngine]
  );

  const scheduleTracks = useCallback(
    (nextBpm, nextMelody, nextDrums, nextDuration, preserveTime = 0) => {
      const engine = ensureAudioEngine();
      const transport = Tone.getTransport();
      transport.stop();
      transport.cancel(0);
      transport.bpm.value = nextBpm || 120;

      for (const player of Object.values(engine.players)) {
        player.unsync();
        player.sync().start(0);
      }

      for (const note of nextMelody) {
        const start = Math.max(0, Number(note.start) || 0);
        const dur = Math.max(0.05, (Number(note.end) || start + 0.2) - start);
        const vel = Math.max(0.05, Math.min(1, (Number(note.velocity) || 96) / 127));
        const freq = Tone.Frequency(note.pitch, 'midi').toNote();
        transport.schedule((time) => {
          engine.synths.melody.triggerAttackRelease(freq, dur, time, vel);
        }, start);
      }

      for (const note of nextDrums) {
        const start = Math.max(0, Number(note.start) || 0);
        const vel = Math.max(0.05, Math.min(1, (Number(note.velocity) || 100) / 127));
        const drumKey = resolveDrumKey(note);
        transport.schedule((time) => {
          triggerDrumHit(engine, drumKey, time, vel);
        }, start);
      }

      transport.scheduleOnce(() => {
        transport.stop();
        transport.seconds = 0;
        setIsPlaying(false);
        setPlayheadTime(0);
      }, nextDuration + 0.15);

      transport.seconds = Math.max(0, Math.min(preserveTime, nextDuration));
    },
    [ensureAudioEngine, triggerDrumHit]
  );

  useEffect(() => {
    const engine = audioRef.current;
    if (!engine) return;
    for (const [key, state] of Object.entries(channels)) {
      const ch = engine.channels[key];
      if (ch) {
        ch.volume.value = state.volume;
        ch.mute = state.muted;
      }
    }
  }, [channels]);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      const transport = Tone.getTransport();
      transport.stop();
      transport.cancel(0);
      if (audioRef.current) {
        Object.values(audioRef.current.players).forEach((p) => {
          p.unsync();
          p.dispose();
        });
        Object.values(audioRef.current.synths).forEach((s) => s.dispose());
        Object.values(audioRef.current.filters || {}).forEach((f) => f.dispose());
        Object.values(audioRef.current.channels).forEach((c) => c.dispose());
        audioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return;
    }

    const updateCursor = () => {
      const current = Tone.getTransport().seconds;
      const clamped = Math.min(current, totalDuration);
      setPlayheadTime(clamped);

      const scroller = scrollContainerRef.current;
      const canvas = canvasRef.current;
      if (scroller && canvas && zoom > 1) {
        const plotW = canvas.clientWidth;
        const cursorX = (clamped / totalDuration) * plotW;
        const viewLeft = scroller.scrollLeft;
        const viewRight = viewLeft + scroller.clientWidth;
        if (cursorX > viewRight - 40 || cursorX < viewLeft) {
          scroller.scrollLeft = Math.max(0, cursorX - scroller.clientWidth * 0.25);
        }
      }

      rafRef.current = requestAnimationFrame(updateCursor);
    };
    rafRef.current = requestAnimationFrame(updateCursor);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, totalDuration, zoom]);

  const drawPianoRoll = useCallback(() => {
    const rulerCanvas = rulerCanvasRef.current;
    const canvas = canvasRef.current;
    const scroller = scrollContainerRef.current;
    if (!rulerCanvas || !canvas || !scroller) return;

    const dpr = window.devicePixelRatio || 1;
    const viewportW = Math.max(240, scroller.clientWidth);
    const maxSafeCssWidth = Math.floor(15000 / dpr);
    const plotW = Math.min(Math.round(viewportW * zoom), maxSafeCssWidth);
    const height = CANVAS_HEIGHT;
    const melodyAreaH = height - HEADER_HEIGHT - DRUM_AREA_HEIGHT;

    if (
      rulerCanvas.width !== Math.floor(RULER_WIDTH * dpr) ||
      rulerCanvas.height !== Math.floor(height * dpr)
    ) {
      rulerCanvas.width = Math.floor(RULER_WIDTH * dpr);
      rulerCanvas.height = Math.floor(height * dpr);
      rulerCanvas.style.width = `${RULER_WIDTH}px`;
      rulerCanvas.style.height = `${height}px`;
    }

    if (
      canvas.width !== Math.floor(plotW * dpr) ||
      canvas.height !== Math.floor(height * dpr)
    ) {
      canvas.width = Math.floor(plotW * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${plotW}px`;
      canvas.style.height = `${height}px`;
    }

    const rCtx = rulerCanvas.getContext('2d');
    const ctx = canvas.getContext('2d');
    if (!rCtx || !ctx) return;

    rCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let minPitch = 48;
    let maxPitch = 84;
    if (melodyNotes.length > 0) {
      const pitches = melodyNotes.map((n) => n.pitch);
      minPitch = Math.max(21, Math.min(...pitches) - 3);
      maxPitch = Math.min(108, Math.max(...pitches) + 3);
      if (maxPitch - minPitch < 14) {
        const mid = Math.round((minPitch + maxPitch) / 2);
        minPitch = Math.max(21, mid - 7);
        maxPitch = Math.min(108, mid + 7);
      }
    }

    const pitchSpan = maxPitch - minPitch + 1;
    const noteRowH = melodyAreaH / pitchSpan;
    const drumTop = HEADER_HEIGHT + melodyAreaH;
    const drumRowH = DRUM_AREA_HEIGHT / DRUM_LANES.length;

    // Pinned left ruler
    rCtx.fillStyle = '#111827';
    rCtx.fillRect(0, 0, RULER_WIDTH, height);
    rCtx.font = '500 10px "JetBrains Mono", monospace';
    rCtx.textBaseline = 'middle';

    rCtx.fillStyle = '#64748b';
    rCtx.fillText('SEEK / BAR', 10, HEADER_HEIGHT / 2);

    for (let p = minPitch; p <= maxPitch; p++) {
      const rowIdx = maxPitch - p;
      const y = HEADER_HEIGHT + rowIdx * noteRowH;
      const isC = p % 12 === 0;
      if (isC) {
        const octave = Math.floor(p / 12) - 1;
        rCtx.fillStyle = '#cbd5e1';
        rCtx.fillText(`C${octave}`, 12, y + noteRowH / 2);
      }
    }

    rCtx.strokeStyle = '#334155';
    rCtx.lineWidth = 1.5;
    rCtx.beginPath();
    rCtx.moveTo(0, drumTop);
    rCtx.lineTo(RULER_WIDTH, drumTop);
    rCtx.stroke();

    DRUM_LANES.forEach((lane, idx) => {
      const y = drumTop + idx * drumRowH;
      rCtx.fillStyle = idx % 2 === 0 ? 'rgba(30, 41, 59, 0.35)' : 'rgba(15, 23, 42, 0.35)';
      rCtx.fillRect(0, y, RULER_WIDTH, drumRowH);

      rCtx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
      rCtx.lineWidth = 1;
      rCtx.beginPath();
      rCtx.moveTo(0, y);
      rCtx.lineTo(RULER_WIDTH, y);
      rCtx.stroke();

      rCtx.fillStyle = hoveredSlot?.laneKey === lane.key ? '#fb923c' : '#fdba74';
      rCtx.fillText(lane.label, 8, y + drumRowH / 2);
    });

    rCtx.strokeStyle = '#1e293b';
    rCtx.lineWidth = 1;
    rCtx.beginPath();
    rCtx.moveTo(RULER_WIDTH - 0.5, 0);
    rCtx.lineTo(RULER_WIDTH - 0.5, height);
    rCtx.stroke();

    // Main timeline canvas
    ctx.fillStyle = '#0d131f';
    ctx.fillRect(0, 0, plotW, height);

    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, plotW, HEADER_HEIGHT);

    const beatSec = 60 / (bpm || 120);
    const totalBeats = Math.ceil(totalDuration / beatSec);
    const totalSteps = Math.ceil(totalDuration / stepDuration);
    const pxPerStep = (stepDuration / totalDuration) * plotW;
    const pxPerBeat = (beatSec / totalDuration) * plotW;
    const pxPerBar = pxPerBeat * 4;
    const barLabelStride =
      pxPerBar >= 48 ? 1 : pxPerBar >= 24 ? 2 : pxPerBar >= 12 ? 4 : 8;

    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';

    if (pxPerStep >= 6) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
      ctx.lineWidth = 1;
      for (let s = 0; s <= totalSteps; s++) {
        if (s % 4 === 0) continue;
        const x = ((s * stepDuration) / totalDuration) * plotW;
        ctx.beginPath();
        ctx.moveTo(x, drumTop);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    }

    for (let b = 0; b <= totalBeats; b++) {
      const t = b * beatSec;
      if (t > totalDuration) break;
      const x = (t / totalDuration) * plotW;
      const isBar = b % 4 === 0;

      if (!isBar && pxPerBeat < 14) continue;

      ctx.strokeStyle = isBar ? 'rgba(148, 163, 184, 0.24)' : 'rgba(148, 163, 184, 0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, HEADER_HEIGHT);
      ctx.lineTo(x, height);
      ctx.stroke();

      if (isBar) {
        const barNumber = b / 4 + 1;
        if ((barNumber - 1) % barLabelStride === 0) {
          ctx.fillStyle = '#94a3b8';
          ctx.fillText(`Bar ${barNumber}`, x + 4, HEADER_HEIGHT / 2);
        }
      }
    }

    for (let p = minPitch; p <= maxPitch; p++) {
      const rowIdx = maxPitch - p;
      const y = HEADER_HEIGHT + rowIdx * noteRowH;
      const isC = p % 12 === 0;
      const isBlackKey = [1, 3, 6, 8, 10].includes(p % 12);

      if (isBlackKey) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
        ctx.fillRect(0, y, plotW, noteRowH);
      }

      ctx.strokeStyle = isC ? 'rgba(148, 163, 184, 0.16)' : 'rgba(148, 163, 184, 0.05)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
    }

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, drumTop);
    ctx.lineTo(plotW, drumTop);
    ctx.stroke();

    DRUM_LANES.forEach((lane, idx) => {
      const y = drumTop + idx * drumRowH;
      ctx.fillStyle = idx % 2 === 0 ? 'rgba(30, 41, 59, 0.28)' : 'rgba(15, 23, 42, 0.28)';
      ctx.fillRect(0, y, plotW, drumRowH);

      if (hoveredSlot && hoveredSlot.laneKey === lane.key) {
        ctx.fillStyle = 'rgba(249, 115, 22, 0.06)';
        ctx.fillRect(0, y, plotW, drumRowH);

        const slotX = ((hoveredSlot.stepIdx * stepDuration) / totalDuration) * plotW;
        const slotW = Math.max(6, pxPerStep);
        ctx.fillStyle = 'rgba(251, 146, 60, 0.22)';
        ctx.fillRect(slotX, y + 6, slotW, drumRowH - 12);
        ctx.strokeStyle = 'rgba(253, 186, 116, 0.7)';
        ctx.lineWidth = 1;
        ctx.strokeRect(slotX, y + 6, slotW, drumRowH - 12);
      }

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
    });

    for (const note of melodyNotes) {
      const x = (note.start / totalDuration) * plotW;
      const w = Math.max(3, ((note.end - note.start) / totalDuration) * plotW);
      const rowIdx = maxPitch - note.pitch;
      const y = HEADER_HEIGHT + rowIdx * noteRowH + 1;
      const h = Math.max(4, noteRowH - 2);
      const alpha = 0.55 + ((note.velocity || 96) / 127) * 0.45;

      ctx.fillStyle = `rgba(59, 130, 246, ${alpha.toFixed(2)})`;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#93c5fd';
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);
    }

    for (const note of drumNotes) {
      const drumKey = resolveDrumKey(note);
      const laneIdx = DRUM_LANES.findIndex((l) => l.key === drumKey);
      if (laneIdx === -1) continue;

      const x = (note.start / totalDuration) * plotW;
      const w = Math.max(7, (((note.end || note.start + stepDuration) - note.start) / totalDuration) * plotW * 0.88);
      const y = drumTop + laneIdx * drumRowH + 7;
      const h = Math.max(12, drumRowH - 14);
      const alpha = 0.65 + ((note.velocity || 100) / 127) * 0.35;

      ctx.fillStyle = `rgba(249, 115, 22, ${alpha.toFixed(2)})`;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#fed7aa';
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);
    }

    const cursorX = (Math.min(playheadTime, totalDuration) / totalDuration) * plotW;
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cursorX, 0);
    ctx.lineTo(cursorX, height);
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(cursorX - 5, 0);
    ctx.lineTo(cursorX + 5, 0);
    ctx.lineTo(cursorX, 8);
    ctx.closePath();
    ctx.fill();
  }, [bpm, drumNotes, hoveredSlot, melodyNotes, playheadTime, stepDuration, totalDuration, zoom]);

  useEffect(() => {
    drawPianoRoll();
  }, [drawPianoRoll]);

  useEffect(() => {
    const handleResize = () => drawPianoRoll();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [drawPianoRoll]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    setError('');
  };

  const handleAnalyzeAndGenerate = async (e) => {
    e.preventDefault();
    if (!selectedFile) {
      setError('Select a .wav or .mp3 audio file before analyzing.');
      return;
    }

    setIsLoading(true);
    setError('');
    handleStop();

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('genre', genre);

      const response = await fetch(API_URL, {
        method: 'POST',
        body: formData,
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.detail || `Server responded with status ${response.status}`);
      }

      const nextBpm = Number(payload.bpm) || 120;
      const nextInstruments = Array.isArray(payload.instrument_notes) ? payload.instrument_notes : [];
      const nextVocals = Array.isArray(payload.vocal_notes) ? payload.vocal_notes : [];
      const fallbackMelody = Array.isArray(payload.melody_notes) ? payload.melody_notes : [];
      const nextMelody =
        nextInstruments.length > 0 || nextVocals.length > 0
          ? [...nextInstruments, ...nextVocals].sort((a, b) => a.start - b.start || a.pitch - b.pitch)
          : fallbackMelody;
      const nextDrums = Array.isArray(payload.drum_notes) ? payload.drum_notes : [];

      const loadedStemDuration = await loadStemPlayers(payload.stems);

      const nextDuration = Math.max(
        8,
        loadedStemDuration,
        nextMelody.reduce((m, n) => Math.max(m, n.end || 0), 0),
        nextDrums.reduce((m, n) => Math.max(m, n.end || 0), 0)
      );

      setBpm(nextBpm);
      setMelodyNotes(nextMelody);
      setDrumNotes(nextDrums);
      setStemDuration(loadedStemDuration);
      setHasTrack(true);
      setPlayheadTime(0);
      setZoom(nextDuration > 45 ? Math.min(8, Math.ceil(nextDuration / 30)) : 1);
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollLeft = 0;
      }

      scheduleTracks(nextBpm, nextMelody, nextDrums, nextDuration, 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process audio file.');
    } finally {
      setIsLoading(false);
    }
  };

  const handlePlayPause = async () => {
    if (!hasTrack && melodyNotes.length === 0 && drumNotes.length === 0) return;
    await Tone.start();
    const transport = Tone.getTransport();

    if (isPlaying) {
      transport.pause();
      setIsPlaying(false);
    } else {
      if (transport.state === 'stopped') {
        scheduleTracks(bpm, melodyNotes, drumNotes, totalDuration, playheadTime);
      }
      transport.start(undefined, playheadTime);
      setIsPlaying(true);
    }
  };

  const handleStop = () => {
    const transport = Tone.getTransport();
    transport.stop();
    transport.seconds = 0;
    setIsPlaying(false);
    setPlayheadTime(0);
  };

  const handleDownloadMix = async () => {
    if (!hasTrack || isExporting) return;

    if (isPlaying) {
      Tone.getTransport().pause();
      setIsPlaying(false);
    }

    setIsExporting(true);
    setError('');

    try {
      const liveEngine = audioRef.current;
      const currentChannels = channelsRef.current;
      const renderDuration = totalDuration + 0.5;

      const renderedToneBuffer = await Tone.Offline(({ transport }) => {
        transport.bpm.value = bpm || 120;

        const offlineChannels = {};
        for (const [key, chState] of Object.entries(currentChannels)) {
          offlineChannels[key] = new Tone.Channel({
            volume: chState.volume,
            mute: chState.muted,
          }).toDestination();
        }

        if (liveEngine?.players) {
          for (const stemKey of STEM_KEYS) {
            const livePlayer = liveEngine.players[stemKey];
            const rawBuffer = livePlayer?.buffer?.get();
            if (rawBuffer && !currentChannels[stemKey].muted) {
              const offlinePlayer = new Tone.Player(rawBuffer).connect(offlineChannels[stemKey]);
              offlinePlayer.sync().start(0);
            }
          }
        }

        if (!currentChannels.melody.muted && melodyNotes.length > 0) {
          const offlineMelodySynth = new Tone.PolySynth(Tone.Synth, {
            oscillator: { type: 'triangle' },
            envelope: { attack: 0.015, decay: 0.25, sustain: 0.35, release: 0.5 },
          }).connect(offlineChannels.melody);

          for (const note of melodyNotes) {
            const start = Math.max(0, Number(note.start) || 0);
            const dur = Math.max(0.05, (Number(note.end) || start + 0.2) - start);
            const vel = Math.max(0.05, Math.min(1, (Number(note.velocity) || 96) / 127));
            const freq = Tone.Frequency(note.pitch, 'midi').toNote();
            transport.schedule((time) => {
              offlineMelodySynth.triggerAttackRelease(freq, dur, time, vel);
            }, start);
          }
        }

        if (drumNotes.length > 0) {
          const offlineKick = new Tone.MembraneSynth({
            pitchDecay: 0.05,
            octaves: 6,
            oscillator: { type: 'sine' },
            envelope: { attack: 0.001, decay: 0.32, sustain: 0.01, release: 0.3 },
          }).connect(offlineChannels.kick);

          const offlineSnare = new Tone.NoiseSynth({
            noise: { type: 'white' },
            envelope: { attack: 0.002, decay: 0.15, sustain: 0, release: 0.06 },
          }).connect(offlineChannels.snare);

          const offlineHat = new Tone.MetalSynth({
            envelope: { attack: 0.001, decay: 0.07, release: 0.02 },
            harmonicity: 5.1,
            modulationIndex: 32,
            resonance: 4200,
            octaves: 1.5,
          }).connect(offlineChannels.hat);

          const offlineClapFilter = new Tone.Filter({
            type: 'bandpass',
            frequency: 1200,
            Q: 1.4,
          }).connect(offlineChannels.clap);

          const offlineClap = new Tone.NoiseSynth({
            noise: { type: 'pink' },
            envelope: { attack: 0.001, decay: 0.19, sustain: 0, release: 0.08 },
          }).connect(offlineClapFilter);

          for (const note of drumNotes) {
            const drumKey = resolveDrumKey(note);
            if (currentChannels[drumKey]?.muted) continue;
            const start = Math.max(0, Number(note.start) || 0);
            const vel = Math.max(0.05, Math.min(1, (Number(note.velocity) || 100) / 127));
            transport.schedule((time) => {
              if (drumKey === 'kick') {
                offlineKick.triggerAttackRelease('C1', '8n', time, vel);
              } else if (drumKey === 'snare') {
                offlineSnare.triggerAttackRelease('16n', time, vel);
              } else if (drumKey === 'clap') {
                offlineClap.triggerAttackRelease('16n', time, vel);
              } else {
                offlineHat.triggerAttackRelease(300, '32n', time, vel * 0.7);
              }
            }, start);
          }
        }

        transport.start(0);
      }, renderDuration);

      const audioBuffer = renderedToneBuffer.get();
      if (!audioBuffer) {
        throw new Error('Failed to render audio mix.');
      }

      const wavBlob = audioBufferToWavBlob(audioBuffer);
      const downloadUrl = URL.createObjectURL(wavBlob);
      const baseName = (selectedFile?.name || 'song').replace(/\.[^/.]+$/, '');
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = `${baseName}_${genre}_mix.wav`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export mix.');
    } finally {
      setIsExporting(false);
    }
  };

  const getDrumCellFromPointer = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const clickTime = Math.max(0, Math.min(totalDuration, (x / Math.max(1, rect.width)) * totalDuration));
    const drumTop = CANVAS_HEIGHT - DRUM_AREA_HEIGHT;

    if (y < drumTop) {
      return { zone: 'seek', time: clickTime };
    }

    const drumRowH = DRUM_AREA_HEIGHT / DRUM_LANES.length;
    const laneIdx = Math.min(DRUM_LANES.length - 1, Math.max(0, Math.floor((y - drumTop) / drumRowH)));
    const lane = DRUM_LANES[laneIdx];
    const stepIdx = Math.max(0, Math.floor(clickTime / stepDuration));
    return { zone: 'drum', lane, stepIdx, time: clickTime };
  };

  const handleCanvasMouseMove = (e) => {
    if (!hasTrack) {
      if (hoveredSlot) setHoveredSlot(null);
      return;
    }
    const hit = getDrumCellFromPointer(e);
    if (!hit || hit.zone !== 'drum') {
      if (hoveredSlot) setHoveredSlot(null);
      return;
    }
    if (hoveredSlot?.laneKey !== hit.lane.key || hoveredSlot?.stepIdx !== hit.stepIdx) {
      setHoveredSlot({ laneKey: hit.lane.key, stepIdx: hit.stepIdx });
    }
  };

  const handleCanvasInteraction = async (e) => {
    if (!hasTrack) return;
    const hit = getDrumCellFromPointer(e);
    if (!hit) return;

    if (hit.zone === 'seek') {
      const targetTime = hit.time;
      setPlayheadTime(targetTime);

      if (isPlaying) {
        await Tone.start();
        const transport = Tone.getTransport();
        transport.stop();
        scheduleTracks(bpm, melodyNotes, drumNotes, totalDuration, targetTime);
        transport.start(undefined, targetTime);
      } else {
        Tone.getTransport().seconds = targetTime;
      }
      return;
    }

    // Toggle drum hit (add or remove) in the clicked lane & 16th-note slot
    const { lane, stepIdx, time: clickTime } = hit;
    const slotStart = stepIdx * stepDuration;
    const matchIndex = drumNotes.findIndex((note) => {
      if (resolveDrumKey(note) !== lane.key) return false;
      const noteStart = Number(note.start) || 0;
      const noteEnd = Number(note.end) || noteStart + stepDuration;
      const inStepWindow = Math.abs(noteStart - slotStart) < stepDuration * 0.55;
      const inHitBounds = clickTime >= noteStart - 0.02 && clickTime <= noteEnd + 0.02;
      return inStepWindow || inHitBounds;
    });

    let nextDrums;
    if (matchIndex !== -1) {
      nextDrums = drumNotes.filter((_, idx) => idx !== matchIndex);
    } else {
      const newNote = {
        instrument: lane.key,
        pitch: lane.pitch,
        start: Number(slotStart.toFixed(4)),
        end: Number((slotStart + stepDuration).toFixed(4)),
        velocity: 108,
      };
      nextDrums = [...drumNotes, newNote].sort((a, b) => a.start - b.start || a.pitch - b.pitch);

      await Tone.start();
      const engine = ensureAudioEngine();
      triggerDrumHit(engine, lane.key, Tone.now() + 0.01, 0.85);
    }

    setDrumNotes(nextDrums);

    const transport = Tone.getTransport();
    const resumePos = isPlaying ? transport.seconds : playheadTime;
    scheduleTracks(bpm, melodyNotes, nextDrums, totalDuration, resumePos);
    if (isPlaying) {
      transport.start(undefined, resumePos);
    }
  };

  const applyZoom = useCallback(
    (nextZoomValue) => {
      const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomValue)));
      const scroller = scrollContainerRef.current;
      const oldZoom = zoom;
      setZoom(clamped);

      if (scroller && oldZoom !== clamped) {
        requestAnimationFrame(() => {
          const ratio = clamped / oldZoom;
          const centerX = scroller.scrollLeft + scroller.clientWidth / 2;
          scroller.scrollLeft = Math.max(0, centerX * ratio - scroller.clientWidth / 2);
        });
      }
    },
    [zoom]
  );

  const handleWheelZoom = (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.25 : 0.8;
    applyZoom(Number((zoom * factor).toFixed(2)));
  };

  const updateChannelVolume = (key, volume) => {
    setChannels((prev) => ({
      ...prev,
      [key]: { ...prev[key], volume: Number(volume) },
    }));
  };

  const toggleChannelMute = (key) => {
    setChannels((prev) => ({
      ...prev,
      [key]: { ...prev[key], muted: !prev[key].muted },
    }));
  };

  const handleToggleRemixMode = () => {
    setChannels((prev) => {
      const enableRemix = !(
        prev.melody.muted &&
        !prev.vocals.muted &&
        !prev.other.muted &&
        !prev.bass.muted
      );
      return {
        ...prev,
        melody: { ...prev.melody, muted: enableRemix },
        vocals: { ...prev.vocals, muted: !enableRemix },
        other: { ...prev.other, muted: !enableRemix },
        bass: { ...prev.bass, muted: !enableRemix },
      };
    });
  };

  return (
    <div className="min-h-screen bg-[#0b0f17] text-slate-100 flex flex-col">
      <header className="border-b border-slate-800 px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-6">
          <span className="text-lg font-semibold tracking-tight text-slate-50 whitespace-nowrap shrink-0">
            Audio-to-MIDI Mixer
          </span>

          <div className="hidden lg:flex items-center gap-3 text-xs text-slate-400 font-mono tabular-nums whitespace-nowrap">
            <span>{bpm.toFixed(1)} BPM</span>
            <span aria-hidden="true">·</span>
            <span>{melodyNotes.length} Melody</span>
            <span aria-hidden="true">·</span>
            <span>{drumNotes.length} Drums</span>
            <span aria-hidden="true">·</span>
            <span>
              {formatTime(playheadTime)} / {formatTime(totalDuration)}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handlePlayPause}
              disabled={!hasTrack || isExporting}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button
              type="button"
              onClick={handleStop}
              disabled={!hasTrack || isExporting}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400"
            >
              <Square className="w-4 h-4" />
              <span>Stop</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadMix}
              disabled={!hasTrack || isExporting}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>{isExporting ? 'Exporting...' : 'Download Mix'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-6 flex flex-col gap-6">
        <form
          onSubmit={handleAnalyzeAndGenerate}
          className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center flex-wrap gap-4 flex-1 min-w-0">
            <label className="inline-flex items-center gap-3 px-4 py-2.5 min-h-[42px] rounded-lg bg-slate-900 border border-slate-700 hover:border-slate-500 cursor-pointer transition-colors min-w-0">
              <Upload className="w-4 h-4 text-slate-400 shrink-0" />
              <span className="text-sm text-slate-200 truncate max-w-[240px]">
                {selectedFile ? selectedFile.name : 'Choose .wav or .mp3 file'}
              </span>
              <input
                type="file"
                accept=".wav,.mp3,audio/wav,audio/mpeg"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>

            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-400 whitespace-nowrap">Genre</span>
              <div className="inline-flex items-center p-1 bg-slate-900 border border-slate-800 rounded-lg">
                {GENRES.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGenre(g.id)}
                    className={`px-3 py-1.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      genre === g.id
                        ? 'bg-slate-700 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading || !selectedFile}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[42px] rounded-lg text-sm font-semibold bg-orange-500 text-slate-950 hover:bg-orange-400 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400"
          >
            {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{isLoading ? 'Processing Audio...' : 'Analyze & Generate'}</span>
          </button>
        </form>

        {error && (
          <div
            role="alert"
            className="px-4 py-3 rounded-lg bg-red-950/60 border border-red-800/80 text-sm text-red-200"
          >
            {error}
          </div>
        )}

        <section className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4">
              <h2 className="text-sm font-semibold text-slate-200">Piano Roll</h2>
              <div className="flex items-center gap-4 text-xs text-slate-400">
                <span className="inline-flex items-center gap-2">
                  <span className="w-3 h-2 rounded-xs bg-blue-500 inline-block" aria-hidden="true" />
                  <span>Melody</span>
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="w-3 h-2 rounded-xs bg-orange-500 inline-block" aria-hidden="true" />
                  <span>Drums (click lane to add/remove)</span>
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Zoom out piano roll"
                onClick={() => applyZoom(Math.max(MIN_ZOOM, Number((zoom / 1.5).toFixed(2))))}
                disabled={zoom <= MIN_ZOOM}
                className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>

              <input
                type="range"
                aria-label="Piano roll zoom"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.5}
                value={zoom}
                onChange={(e) => applyZoom(e.target.value)}
                className="w-24 sm:w-32 accent-blue-500 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
              />

              <button
                type="button"
                aria-label="Zoom in piano roll"
                onClick={() => applyZoom(Math.min(MAX_ZOOM, Number((zoom * 1.5).toFixed(2))))}
                disabled={zoom >= MAX_ZOOM}
                className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>

              <span className="text-xs font-mono tabular-nums text-slate-400 min-w-[46px] text-right">
                {Math.round(zoom * 100)}%
              </span>

              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  if (scrollContainerRef.current) scrollContainerRef.current.scrollLeft = 0;
                }}
                disabled={zoom === 1}
                className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-md text-xs font-medium bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                <Maximize2 className="w-3 h-3" />
                <span>Fit</span>
              </button>
            </div>
          </div>

          <div className="relative flex w-full">
            <canvas
              ref={rulerCanvasRef}
              className="block shrink-0 bg-[#111827]"
              aria-hidden="true"
            />
            <div
              ref={scrollContainerRef}
              onWheel={handleWheelZoom}
              className="flex-1 overflow-x-auto overflow-y-hidden"
            >
              <canvas
                ref={canvasRef}
                onClick={handleCanvasInteraction}
                onMouseMove={handleCanvasMouseMove}
                onMouseLeave={() => setHoveredSlot(null)}
                className={`block ${hoveredSlot ? 'cursor-crosshair' : 'cursor-pointer'}`}
              />
            </div>

            {!hasTrack && !isLoading && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-4">
                <p className="text-sm text-slate-400 bg-[#0d131f]/90 border border-slate-800 px-4 py-2.5 rounded-lg text-center">
                  Upload a .wav or .mp3 recording and click Analyze &amp; Generate to transcribe melody notes and edit AI drums.
                </p>
              </div>
            )}
          </div>
        </section>

        <section aria-label="Channel Mixer" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-200">Channel Mixer</h2>
            <button
              type="button"
              aria-pressed={isRemixMode}
              onClick={handleToggleRemixMode}
              disabled={!stemsReady}
              className={`inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg text-sm font-medium border transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                isRemixMode
                  ? 'bg-orange-500 border-orange-400 text-slate-950 hover:bg-orange-400'
                  : 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
              }`}
            >
              <Disc3 className="w-4 h-4" />
              <span>{isRemixMode ? 'Remix Mode: On' : 'Remix Mode'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {['vocals', 'other', 'bass'].map((key) => {
              const channel = channels[key];
              return (
                <div
                  key={key}
                  className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-col gap-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">{channel.label}</h3>
                      <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                        {stemsReady ? 'Stem ready' : 'Awaiting track'}
                      </p>
                    </div>

                    <button
                      type="button"
                      aria-pressed={channel.muted}
                      onClick={() => toggleChannelMute(key)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                        channel.muted
                          ? 'bg-red-950/70 border-red-800 text-red-200 hover:bg-red-900/70'
                          : 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                      }`}
                    >
                      {channel.muted ? (
                        <VolumeX className="w-3.5 h-3.5" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span>{channel.muted ? 'Muted' : 'Mute'}</span>
                    </button>
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor={`vol-${key}`} className="text-slate-400">
                        Volume
                      </label>
                      <span className="font-mono tabular-nums text-slate-200">
                        {formatDb(channel.volume)}
                      </span>
                    </div>
                    <input
                      id={`vol-${key}`}
                      type="range"
                      min={-30}
                      max={6}
                      step={0.5}
                      value={channel.volume}
                      onChange={(e) => updateChannelVolume(key, e.target.value)}
                      className="w-full accent-emerald-500 cursor-pointer h-2 bg-slate-800 rounded-lg"
                    />
                    <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500">
                      <span>-30 dB</span>
                      <span>0 dB</span>
                      <span>+6 dB</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {['melody', 'kick', 'snare', 'hat', 'clap'].map((key) => {
              const channel = channels[key];
              return (
                <div
                  key={key}
                  className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-col gap-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-slate-100 truncate">
                        {channel.label}
                      </h3>
                      <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                        {channelCounts[key]} events
                      </p>
                    </div>

                    <button
                      type="button"
                      aria-pressed={channel.muted}
                      onClick={() => toggleChannelMute(key)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                        channel.muted
                          ? 'bg-red-950/70 border-red-800 text-red-200 hover:bg-red-900/70'
                          : 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                      }`}
                    >
                      {channel.muted ? (
                        <VolumeX className="w-3.5 h-3.5" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span>{channel.muted ? 'Muted' : 'Mute'}</span>
                    </button>
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor={`vol-${key}`} className="text-slate-400">
                        Volume
                      </label>
                      <span className="font-mono tabular-nums text-slate-200">
                        {formatDb(channel.volume)}
                      </span>
                    </div>
                    <input
                      id={`vol-${key}`}
                      type="range"
                      min={-30}
                      max={6}
                      step={0.5}
                      value={channel.volume}
                      onChange={(e) => updateChannelVolume(key, e.target.value)}
                      className="w-full accent-blue-500 cursor-pointer h-2 bg-slate-800 rounded-lg"
                    />
                    <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500">
                      <span>-30 dB</span>
                      <span>0 dB</span>
                      <span>+6 dB</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
