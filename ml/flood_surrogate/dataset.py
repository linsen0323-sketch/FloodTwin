from pathlib import Path
import numpy as np
import torch
from torch.utils.data import Dataset


class FloodSurrogateDataset(Dataset):
    """Memory-mapped dataset for 128x128 shallow-water surrogate modeling with exact D4 symmetry."""

    def __init__(self, data_dir: str | Path, split: str = "train", augment: bool = False):
        self.data_dir = Path(data_dir)
        self.split = split
        self.augment = augment

        meta_probe = np.load(self.data_dir / f"{split}_meta.npy", mmap_mode="r")
        self.length = int(meta_probe.shape[0])
        del meta_probe

        self._x = None
        self._y = None
        self._meta = None
        self._focus_masks = None

    def _ensure_open(self) -> None:
        if self._x is None:
            self._x = np.load(self.data_dir / f"{self.split}_x.npy", mmap_mode="r")
            self._y = np.load(self.data_dir / f"{self.split}_y.npy", mmap_mode="r")
            self._meta = np.load(self.data_dir / f"{self.split}_meta.npy", mmap_mode="r")
            self._focus_masks = np.load(self.data_dir / "scenario_focus_masks.npy", mmap_mode="r")

    def __len__(self) -> int:
        return self.length

    def __getitem__(self, index: int):
        self._ensure_open()
        x = np.array(self._x[index], dtype=np.float32, copy=True)
        y = np.array(self._y[index], dtype=np.float32, copy=True)
        meta = np.array(self._meta[index], dtype=np.int64, copy=True)
        scenario_idx = int(meta[0])

        focus_mask = np.array(self._focus_masks[scenario_idx], dtype=np.float32, copy=True)
        # Ensure sandbag walls / buildings placed inside focus zone are excluded from open focus cells
        focus_mask *= (1.0 - x[3:4])

        if self.augment:
            # Flip along W (x-axis) -> negate slope_x (ch 1)
            if np.random.random() < 0.5:
                x = np.flip(x, axis=2)
                y = np.flip(y, axis=2)
                focus_mask = np.flip(focus_mask, axis=2)
                x = x.copy()
                x[1] = -x[1]

            # Flip along H (z-axis) -> negate slope_z (ch 2)
            if np.random.random() < 0.5:
                x = np.flip(x, axis=1)
                y = np.flip(y, axis=1)
                focus_mask = np.flip(focus_mask, axis=1)
                x = x.copy()
                x[2] = -x[2]

            # Transpose (H <-> W) -> swap slope_x (ch 1) and slope_z (ch 2)
            if np.random.random() < 0.5:
                x = np.swapaxes(x, 1, 2).copy()
                y = np.swapaxes(y, 1, 2).copy()
                focus_mask = np.swapaxes(focus_mask, 1, 2).copy()
                x[1], x[2] = x[2].copy(), x[1].copy()

        x = np.ascontiguousarray(x, dtype=np.float32)
        y = np.ascontiguousarray(y, dtype=np.float32)
        focus_mask = np.ascontiguousarray(focus_mask, dtype=np.float32)

        return (
            torch.from_numpy(x),
            torch.from_numpy(y),
            torch.from_numpy(focus_mask),
            torch.from_numpy(meta),
        )
