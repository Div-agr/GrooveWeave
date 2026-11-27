import io
import math
import shutil
import struct
import sys
import wave
from pathlib import Path

import torch
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR.parent) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR.parent))

from backend.drum_gen import generate_drums, load_drum_model  # noqa: E402
from backend.main import STEMS_ROOT, app  # noqa: E402


def make_sine_wav_bytes(duration_s: float = 3.0, sample_rate: int = 22050, freq_hz: float = 440.0) -> bytes:
    num_samples = int(duration_s * sample_rate)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(num_samples):
            sample = int(0.4 * 32767 * math.sin(2.0 * math.pi * freq_hz * (i / sample_rate)))
            frames.extend(struct.pack("<h", sample))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def verify_model_and_drum_gen() -> None:
    model_path = BACKEND_DIR / "drum_model.pt"
    model = load_drum_model(model_path)
    total_params = sum(p.numel() for p in model.parameters())
    device = next(model.parameters()).device
    print(f"[Model] Loaded {model_path.name} | params={total_params:,} | device={device}")

    dummy_onsets = torch.randint(0, 2, (4, 32), dtype=torch.int64)
    drum_notes = generate_drums(
        windows=dummy_onsets.tolist(),
        step_duration=0.125,
        genre="hiphop",
        model_path=model_path,
    )
    print(f"[DrumGen] Generated {len(drum_notes)} drum notes for (4, 32) onset grid (genre='hiphop')")

    for note in drum_notes:
        assert note["pitch"] in {36, 38, 42}, f"Invalid drum pitch: {note['pitch']}"
        assert 0.0 <= note["start"] < note["end"], f"Invalid timestamps: {note}"
        assert 1 <= note["velocity"] <= 127, f"Invalid velocity: {note['velocity']}"


def verify_process_endpoint() -> None:
    wav_bytes = make_sine_wav_bytes(duration_s=3.0)
    client = TestClient(app)

    response = client.post(
        "/process",
        files={"file": ("synthetic_sine.wav", wav_bytes, "audio/wav")},
        data={"genre": "hiphop"},
    )
    assert response.status_code == 200, f"/process failed ({response.status_code}): {response.text}"

    payload = response.json()
    for key in ("bpm", "instrument_notes", "vocal_notes", "drum_notes", "stems"):
        assert key in payload, f"Missing response key: {key}"

    assert isinstance(payload["bpm"], (int, float)) and payload["bpm"] > 0
    for stem_key in ("vocals", "other", "bass"):
        stem_url = payload["stems"][stem_key]
        stem_res = client.get(stem_url)
        assert stem_res.status_code == 200, f"Stem fetch failed for {stem_url}"

    for note in payload["drum_notes"]:
        assert note["pitch"] in {36, 38, 42}
        assert 0.0 <= note["start"] < note["end"]
        assert 1 <= note["velocity"] <= 127

    print(
        f"[Pipeline] POST /process OK | bpm={payload['bpm']:.1f} | "
        f"inst={len(payload['instrument_notes'])} | vocal={len(payload['vocal_notes'])} | "
        f"drums={len(payload['drum_notes'])}"
    )

    stem_job_dir = STEMS_ROOT / Path(payload["stems"]["vocals"]).parent.name
    if stem_job_dir.exists() and stem_job_dir.parent == STEMS_ROOT:
        shutil.rmtree(stem_job_dir, ignore_errors=True)


if __name__ == "__main__":
    verify_model_and_drum_gen()
    verify_process_endpoint()
    print("All pipeline verification checks passed.")
