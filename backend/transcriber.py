import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pretty_midi
from basic_pitch.inference import predict

STEM_NAMES = ("vocals", "other", "bass", "drums")
ALLOWED_EXTENSIONS = {".wav", ".mp3"}

_SEPARATOR = None


def _get_separator():
    global _SEPARATOR
    if _SEPARATOR is None:
        from demucs.api import Separator

        _SEPARATOR = Separator(model="htdemucs")
    return _SEPARATOR


def separate_stems(audio_path: str, output_dir: str) -> dict[str, str]:
    path = Path(audio_path)
    if not path.is_file():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")
    if path.suffix.lower() not in ALLOWED_EXTENSIONS:
        raise ValueError(f"Unsupported audio format: {path.suffix}")

    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        from demucs.audio import save_audio

        separator = _get_separator()
        _, separated = separator.separate_audio_file(str(path))
        for stem_name in STEM_NAMES:
            if stem_name not in separated:
                raise RuntimeError(f"Missing expected stem '{stem_name}' from htdemucs")
            save_audio(separated[stem_name], str(out_dir / f"{stem_name}.wav"), samplerate=separator.samplerate)
    except ImportError:
        subprocess.run(
            [sys.executable, "-m", "demucs", "-n", "htdemucs", "-o", str(out_dir), str(path)],
            check=True,
            shell=False,
        )
        demucs_dir = out_dir / "htdemucs" / path.stem
        for stem_name in STEM_NAMES:
            src = demucs_dir / f"{stem_name}.wav"
            dst = out_dir / f"{stem_name}.wav"
            if src.is_file() and src.resolve() != dst.resolve():
                shutil.move(str(src), str(dst))

    stem_paths: dict[str, str] = {}
    for stem_name in STEM_NAMES:
        stem_file = out_dir / f"{stem_name}.wav"
        if not stem_file.is_file():
            raise RuntimeError(f"Demucs did not produce expected stem: {stem_file}")
        stem_paths[stem_name] = str(stem_file)

    return stem_paths


def _predict_notes(stem_path: str) -> list[dict[str, Any]]:
    _, midi_data, _ = predict(stem_path)
    if not isinstance(midi_data, pretty_midi.PrettyMIDI):
        raise RuntimeError("Expected PrettyMIDI output from basic_pitch.inference.predict")

    notes = [
        {
            "pitch": int(note.pitch),
            "start": float(note.start),
            "end": float(note.end),
            "velocity": int(note.velocity),
        }
        for instrument in midi_data.instruments
        for note in instrument.notes
    ]
    notes.sort(key=lambda n: (n["start"], n["pitch"]))
    return notes


def transcribe_audio(
    audio_path: str,
    stems_dir: str | None = None,
    stem_url_prefix: str = "/stems",
) -> dict[str, Any]:
    path = Path(audio_path)
    out_dir = Path(stems_dir) if stems_dir else path.parent / f"{path.stem}_stems"
    stem_paths = separate_stems(str(path), str(out_dir))

    instrument_notes = _predict_notes(stem_paths["other"])
    vocal_notes = _predict_notes(stem_paths["vocals"])

    prefix = stem_url_prefix.rstrip("/")
    return {
        "instrument_notes": instrument_notes,
        "vocal_notes": vocal_notes,
        "stems": {
            "vocals": f"{prefix}/vocals.wav",
            "other": f"{prefix}/other.wav",
            "bass": f"{prefix}/bass.wav",
        },
    }
