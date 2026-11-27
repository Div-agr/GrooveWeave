# GrooveWeave

**Polyphonic Audio-to-MIDI Transcription & Conditional AI Drum Remix Studio**

GrooveWeave is an end-to-end full-stack music production and machine learning studio that separates raw audio into individual stems, transcribes melodic and vocal lines into quantized MIDI, and synthesizes genre-conditioned drum accompaniments using a custom PyTorch Transformer—complete with an interactive multi-track Web Audio mixer.

---

## Key Features

* **4-Stem Source Separation:** Isolates uploaded audio into `vocals`, `drums`, `bass`, and `other` stems using Meta's Hybrid Transformer Demucs (`htdemucs`).
* **Polyphonic Audio-to-MIDI Transcription:** Converts separated harmonic and vocal stems into time-aligned MIDI note events using Spotify's `Basic Pitch` (ONNX Runtime backend) and `Librosa` beat/tempo tracking.
* **Genre-Conditioned AI Drum Generator:** Generates 16th-note quantized drum patterns across **4 drum voices** (`kick`, `snare`, `hi-hat`, `clap`) conditioned on extracted rhythmic onset density and genre embeddings (`rock`, `hiphop`, `funk`, and 74 Groove MIDI styles).
* **Multi-Track Web Audio Studio:** Interactive React + `Tone.js` mixer supporting real-time stem playback, solo/mute routing, per-bus volume controls, genre regeneration, and MIDI export.

---

## System Architecture

```text
Audio Upload (.mp3 / .wav)
        │
        ▼
┌───────────────────────────────┐
│  1. Source Separation         │  Meta HTDemucs (4 Stems: vocals, drums, bass, other)
└───────────────┬───────────────┘
                │
                ▼
┌───────────────────────────────┐
│  2. Tempo & MIDI Extraction   │  Librosa Beat Tracking + Spotify Basic Pitch (ONNX)
└───────────────┬───────────────┘
                │
                ▼
┌───────────────────────────────┐
│  3. AI Drum Accompaniment     │  Conditional Transformer Encoder (3 layers, d_model=64)
└───────────────┬───────────────┘
                │
                ▼
┌───────────────────────────────┐
│  4. Multi-Track Web Mixer     │  FastAPI REST Endpoints ──► React + Tone.js Studio
└───────────────────────────────┘
```

---

## Model & Training Details

* **Architecture:** 3-layer Conditional Transformer Encoder (`d_model=64`, `nhead=4`, `dim_feedforward=256`, ~157K parameters) fusing projected 16th-note onset sequences, learned positional embeddings, and style embeddings.
* **Dataset:** Trained on 2-bar (32-step) 4/4 sequences extracted from the **Magenta Groove MIDI Dataset (GMD)** across **74 musical genres**.
* **Output Channels:** Predicts multi-label hit probabilities and MIDI velocities across 4 General MIDI percussion channels:
  * `Kick` (GM 36)
  * `Snare` (GM 38)
  * `Hi-Hat` (GM 42)
  * `Clap` (GM 39)

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Backend & API** | Python 3.12, FastAPI, Uvicorn |
| **Audio & ML Pipeline** | PyTorch, ONNX Runtime, Demucs (`htdemucs`), Basic Pitch, Librosa, PrettyMIDI, SciPy, NumPy, FFmpeg |
| **Frontend & Audio Engine** | React, Vite, Tailwind CSS, Tone.js (Web Audio API) |

---

## Project Structure

```text
grooveweave/
├── backend/
│   ├── main.py               # FastAPI server & audio processing endpoints
│   ├── transcriber.py        # Demucs separation, BPM estimation & Basic Pitch transcription
│   ├── drum_gen.py           # Conditional DrumTransformer architecture & inference engine
│   ├── drum_model.pt         # Pretrained PyTorch model weights & genre mappings
│   ├── verify_pipeline.py    # End-to-end backend smoke test suite
│   └── requirements.txt      # Python dependencies
├── src/                      # React frontend & Tone.js multi-track mixer
├── package.json              # Node dependencies & Vite scripts
└── README.md
```

---

## Local Setup & Installation

### Prerequisites
* **Python 3.11 or 3.12**
* **Node.js 20+** and **npm**
* **FFmpeg** installed and available on system `PATH`

### 1. Backend Setup

```bash
cd backend
python -m venv .venv

# Windows (PowerShell)
.venv\Scripts\Activate.ps1
# macOS / Linux
# source .venv/bin/activate

pip install -r requirements.txt
pip install "numpy<2.0" "setuptools<81.0" onnxruntime mir-eval "resampy<0.4.3" "librosa<1.0" "scipy<1.14" "uvicorn[standard]"
pip install --no-deps basic-pitch==0.4.0
```

Run the end-to-end verification suite to confirm model loading, stem separation, and transcription:

```bash
python verify_pipeline.py
```

Start the FastAPI server on port `8000`:

```bash
python -m uvicorn main:app --reload --port 8000
```

### 2. Frontend Setup

Open a second terminal in the project root directory:

```bash
npm install --legacy-peer-deps
npm run dev
```

Open `http://localhost:3000` in your browser to upload an audio track and start remixing.

---

## API Overview

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/process` | Accepts an audio file and target `genre`, runs 4-stem separation, extracts BPM and MIDI notes, and returns separated stem URLs plus generated AI drum events. |
| `POST` | `/regenerate-drums` | Re-runs `DrumTransformer` inference on existing extracted onset windows with a new genre or probability threshold without re-running stem separation. |

---
