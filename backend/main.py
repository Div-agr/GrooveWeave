import os
import shutil
import tempfile
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

try:
    from backend.drum_gen import GENRE_MAP, generate_drums
    from backend.rhythm import extract_rhythm_grid
    from backend.transcriber import transcribe_audio
except ImportError:
    from drum_gen import GENRE_MAP, generate_drums
    from rhythm import extract_rhythm_grid
    from transcriber import transcribe_audio

ALLOWED_EXTENSIONS = {".wav", ".mp3"}
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
STEMS_ROOT = (Path(__file__).resolve().parent / "stems").resolve()
STEMS_ROOT.mkdir(parents=True, exist_ok=True)

default_origins = "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173"
allowed_origins = [
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", default_origins).split(",")
    if origin.strip()
]

app = FastAPI(title="Audio-to-MIDI & AI Drum Mixer API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["POST", "GET", "OPTIONS"],
    allow_headers=["*"],
)

app.mount("/stems", StaticFiles(directory=str(STEMS_ROOT)), name="stems")


@app.post("/process")
async def process_audio(
    file: UploadFile = File(...),
    genre: str = Form(...),
) -> dict[str, Any]:
    genre_key = genre.strip().lower()
    if genre_key not in GENRE_MAP:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid genre '{genre}'. Allowed values: {', '.join(GENRE_MAP)}",
        )

    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio format. Only .wav and .mp3 files are accepted.",
        )

    job_id = uuid.uuid4().hex
    job_stems_dir = (STEMS_ROOT / job_id).resolve()
    if not str(job_stems_dir).startswith(str(STEMS_ROOT) + os.sep):
        raise HTTPException(status_code=400, detail="Invalid stem directory.")

    tmp_path: Path | None = None
    succeeded = False
    try:
        total_bytes = 0
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp_path = Path(tmp.name)
            while chunk := await file.read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Uploaded audio exceeds 50 MB limit.")
                tmp.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

        transcription = transcribe_audio(
            str(tmp_path),
            stems_dir=str(job_stems_dir),
            stem_url_prefix=f"/stems/{job_id}",
        )
        instrument_notes = transcription["instrument_notes"]
        vocal_notes = transcription["vocal_notes"]
        combined_notes = sorted(
            [*instrument_notes, *vocal_notes],
            key=lambda n: (n["start"], n["pitch"]),
        )

        rhythm = extract_rhythm_grid(str(tmp_path), combined_notes)
        drum_notes = generate_drums(
            windows=rhythm["windows"],
            step_duration=rhythm["step_duration"],
            genre=genre_key,
        )

        succeeded = True
        return {
            "bpm": float(rhythm["bpm"]),
            "instrument_notes": instrument_notes,
            "vocal_notes": vocal_notes,
            "melody_notes": combined_notes,
            "drum_notes": drum_notes,
            "stems": transcription["stems"],
        }
    except HTTPException:
        raise
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        await file.close()
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        if not succeeded and job_stems_dir.exists():
            shutil.rmtree(job_stems_dir, ignore_errors=True)
