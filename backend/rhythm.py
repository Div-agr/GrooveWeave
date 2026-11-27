from pathlib import Path
from typing import Any

import librosa
import numpy as np


def extract_rhythm_grid(audio_path: str, notes: list[dict[str, Any]]) -> dict[str, Any]:
    path = Path(audio_path)
    if not path.is_file():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    y, sr = librosa.load(str(path), sr=None, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))

    tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
    bpm = float(np.asarray(tempo).reshape(-1)[0]) if np.size(tempo) > 0 else 0.0
    if not np.isfinite(bpm) or bpm <= 0.0:
        bpm = 120.0

    beat_dur = 60.0 / bpm
    step_duration = beat_dur / 4.0

    beat_times = librosa.frames_to_time(beat_frames, sr=sr).astype(float)
    if beat_times.size == 0:
        beat_times = np.array([0.0], dtype=float)

    onsets = np.array([float(n["start"]) for n in notes], dtype=float) if notes else np.empty(0, dtype=float)
    max_time = max(duration, float(onsets.max()) if onsets.size > 0 else 0.0)

    if onsets.size > 0:
        min_onset = float(onsets.min())
        while min_onset < beat_times[0] - 0.5 * step_duration:
            prepended = beat_times[0] - np.arange(8, 0, -1, dtype=float) * beat_dur
            beat_times = np.concatenate([prepended, beat_times])

    beats = beat_times.tolist()
    while beats[-1] < max_time:
        beats.append(beats[-1] + beat_dur)

    num_windows = max(1, int(np.ceil((len(beats) - 1) / 8)))
    needed_beats = num_windows * 8 + 1
    while len(beats) < needed_beats:
        beats.append(beats[-1] + beat_dur)

    beat_arr = np.asarray(beats[:needed_beats], dtype=float)
    subdivisions = np.arange(4, dtype=float)[None, :] * 0.25
    step_times = (beat_arr[:-1, None] + (beat_arr[1:] - beat_arr[:-1])[:, None] * subdivisions).ravel()

    windows: list[np.ndarray] = [np.zeros(32, dtype=int) for _ in range(num_windows)]
    if onsets.size > 0 and step_times.size > 0:
        midpoints = 0.5 * (step_times[:-1] + step_times[1:])
        slot_indices = np.searchsorted(midpoints, onsets)
        for idx in slot_indices:
            win_idx, step_idx = divmod(int(idx), 32)
            if 0 <= win_idx < num_windows:
                windows[win_idx][step_idx] = 1

    return {
        "bpm": float(bpm),
        "windows": [w.tolist() for w in windows],
        "step_duration": float(step_duration),
    }
