from pathlib import Path
from typing import Any

import torch
import torch.nn as nn

GENRE_MAP: dict[str, int] = {
    "rock": 59,
    "hiphop": 19,
    "funk": 9,
}

DRUM_INSTRUMENTS: tuple[tuple[str, int], ...] = (
    ("kick", 36),
    ("snare", 38),
    ("hat", 42),
    ("clap", 39),
)

THRESHOLD = 0.45
DEFAULT_MODEL_PATHS = (
    Path("drum_model.pt"),
    Path(__file__).resolve().parent / "drum_model.pt",
)


class DrumTransformer(nn.Module):
    def __init__(
        self,
        seq_len: int = 32,
        num_genres: int = 74,
        d_model: int = 64,
        nhead: int = 4,
        num_layers: int = 3,
        dim_feedforward: int = 256,
        dropout: float = 0.1,
        num_instruments: int = 3,
    ) -> None:
        super().__init__()
        self.onset_proj = nn.Linear(1, d_model)
        self.pos_emb = nn.Parameter(torch.zeros(1, seq_len, d_model))
        self.genre_emb = nn.Embedding(num_genres, d_model)
        encoder_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=dim_feedforward,
            dropout=dropout,
            batch_first=True,
        )
        self.transformer = nn.TransformerEncoder(encoder_layer, num_layers=num_layers)
        self.head = nn.Linear(d_model, num_instruments)

    def forward(self, onsets: torch.Tensor, genre_id: int | torch.Tensor) -> torch.Tensor:
        x = self.onset_proj(onsets.unsqueeze(-1).float()) + self.pos_emb[:, : onsets.size(1), :]
        if isinstance(genre_id, int):
            g = torch.full((onsets.size(0),), genre_id, dtype=torch.long, device=onsets.device)
        else:
            g = genre_id.to(device=onsets.device, dtype=torch.long)
            if g.dim() == 0:
                g = g.expand(onsets.size(0))
        x = x + self.genre_emb(g).unsqueeze(1)
        x = self.transformer(x)
        return torch.sigmoid(self.head(x))


_MODEL_CACHE: dict[Path, nn.Module] = {}
_GENRE_CACHE: dict[Path, dict[str, int]] = {}


def _resolve_model_path(model_path: str | Path | None = None) -> Path:
    if model_path is not None:
        resolved = Path(model_path)
        if not resolved.is_file():
            raise FileNotFoundError(f"Drum model not found: {resolved}")
        return resolved

    for candidate in DEFAULT_MODEL_PATHS:
        if candidate.is_file():
            return candidate
    raise FileNotFoundError("Drum model 'drum_model.pt' not found in working directory or backend/")


def load_drum_model(model_path: str | Path | None = None) -> nn.Module:
    resolved = _resolve_model_path(model_path).resolve()
    if resolved in _MODEL_CACHE:
        return _MODEL_CACHE[resolved]

    checkpoint = torch.load(resolved, map_location="cpu", weights_only=True)
    if isinstance(checkpoint, nn.Module):
        model = checkpoint
        genre_to_idx = dict(GENRE_MAP)
    elif isinstance(checkpoint, dict):
        state_dict = checkpoint.get("model_state_dict", checkpoint.get("state_dict", checkpoint))
        config = checkpoint.get("config", {})
        genre_to_idx = checkpoint.get("genre_to_idx", GENRE_MAP)
        num_genres = int(state_dict["genre_emb.weight"].shape[0]) if "genre_emb.weight" in state_dict else len(genre_to_idx)
        dim_feedforward = (
            int(state_dict["transformer.layers.0.linear1.weight"].shape[0])
            if "transformer.layers.0.linear1.weight" in state_dict
            else 256
        )
        num_instruments = (
            int(state_dict["head.weight"].shape[0])
            if "head.weight" in state_dict
            else int(config.get("num_instruments", 3))
        )
        model = DrumTransformer(
            seq_len=int(config.get("seq_len", 32)),
            num_genres=num_genres,
            d_model=int(config.get("d_model", 64)),
            nhead=int(config.get("nhead", 4)),
            num_layers=int(config.get("num_layers", 3)),
            dim_feedforward=dim_feedforward,
            num_instruments=num_instruments,
        )
        model.load_state_dict(state_dict)
    else:
        raise RuntimeError(f"Unsupported checkpoint format in {resolved}")

    model.eval()
    _MODEL_CACHE[resolved] = model
    _GENRE_CACHE[resolved] = {str(k).lower(): int(v) for k, v in genre_to_idx.items()}
    return model


def generate_drums(
    windows: list[list[int]],
    step_duration: float,
    genre: str | int = "rock",
    model_path: str | Path | None = None,
    threshold: float = THRESHOLD,
) -> list[dict[str, Any]]:
    if not windows:
        return []

    resolved = _resolve_model_path(model_path).resolve()
    model = load_drum_model(resolved)
    genre_map = _GENRE_CACHE.get(resolved, GENRE_MAP)
    num_genres = model.genre_emb.num_embeddings if hasattr(model, "genre_emb") else len(genre_map)

    if isinstance(genre, str):
        genre_key = genre.strip().lower()
        if genre_key not in genre_map:
            raise ValueError(f"Unsupported genre '{genre}'. Available: {', '.join(sorted(genre_map))}")
        genre_id = genre_map[genre_key]
    else:
        genre_id = int(genre)
        if not 0 <= genre_id < num_genres:
            raise ValueError(f"Invalid genre_id: {genre_id}")

    onset_tensor = torch.tensor(windows, dtype=torch.float32)

    with torch.no_grad():
        probs = model(onset_tensor, genre_id).cpu()

    drum_notes: list[dict[str, Any]] = []
    num_windows, num_steps, num_instruments = probs.shape
    for w_idx in range(num_windows):
        for s_idx in range(num_steps):
            start = (w_idx * num_steps + s_idx) * float(step_duration)
            end = start + float(step_duration)
            for inst_idx in range(min(num_instruments, len(DRUM_INSTRUMENTS))):
                prob = float(probs[w_idx, s_idx, inst_idx].item())
                if prob > threshold:
                    name, pitch = DRUM_INSTRUMENTS[inst_idx]
                    velocity = max(1, min(127, int(round(prob * 127))))
                    drum_notes.append(
                        {
                            "instrument": name,
                            "pitch": pitch,
                            "start": float(start),
                            "end": float(end),
                            "velocity": velocity,
                        }
                    )

    drum_notes.sort(key=lambda n: (n["start"], n["pitch"]))
    return drum_notes
