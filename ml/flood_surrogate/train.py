import argparse
import json
import os
import random
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import DataLoader

from dataset import FloodSurrogateDataset
from model import FloodResUNet


def resolve_default_data_dir() -> Path:
    here = Path(__file__).resolve().parent
    local_data = here / "data"
    if local_data.exists():
        return local_data
    sibling_data = here.parent / "AI算法大赛" / "ml" / "flood_surrogate" / "data"
    if sibling_data.exists():
        return sibling_data
    return local_data


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)


def compute_physics_loss(
    pred: torch.Tensor,
    target: torch.Tensor,
    open_mask: torch.Tensor,
    focus_mask: torch.Tensor,
) -> tuple[torch.Tensor, dict[str, float]]:
    pred_h = pred[:, 0:1]
    pred_q = pred[:, 1:2]
    true_h = target[:, 0:1]
    true_q = target[:, 1:2]

    wet_mask = (true_h > 0.05).float()
    weight_h = (1.0 + 2.0 * focus_mask + 1.5 * wet_mask) * open_mask
    open_denom = open_mask.sum().clamp_min(1.0)

    loss_h = (F.smooth_l1_loss(pred_h, true_h, beta=0.05, reduction="none") * weight_h).sum() / open_denom
    loss_q = (F.smooth_l1_loss(pred_q, true_q, beta=0.05, reduction="none") * open_mask).sum() / open_denom

    # Spatial gradient loss preserves sharp hydrostatic steps across sandbag barriers
    open_dx = open_mask[:, :, :, 1:] * open_mask[:, :, :, :-1]
    open_dz = open_mask[:, :, 1:, :] * open_mask[:, :, :-1, :]
    grad_x_err = (pred_h[:, :, :, 1:] - pred_h[:, :, :, :-1]) - (true_h[:, :, :, 1:] - true_h[:, :, :, :-1])
    grad_z_err = (pred_h[:, :, 1:, :] - pred_h[:, :, :-1, :]) - (true_h[:, :, 1:, :] - true_h[:, :, :-1, :])
    loss_grad = (
        (grad_x_err.abs() * open_dx).sum() / open_dx.sum().clamp_min(1.0)
        + (grad_z_err.abs() * open_dz).sum() / open_dz.sum().clamp_min(1.0)
    ) * 0.5

    total = loss_h + 0.35 * loss_q + 0.25 * loss_grad
    return total, {
        "loss": float(total.item()),
        "loss_h": float(loss_h.item()),
        "loss_q": float(loss_q.item()),
        "loss_grad": float(loss_grad.item()),
    }


@torch.no_grad()
def evaluate(model: torch.nn.Module, loader: DataLoader, device: torch.device) -> dict[str, float]:
    model.eval()
    open_pixels = 0.0
    focus_pixels = 0.0
    depth_abs_sum = 0.0
    depth_sq_sum = 0.0
    focus_abs_sum = 0.0
    flux_abs_sum = 0.0

    inter_15 = 0.0
    union_15 = 0.0
    inter_40 = 0.0
    union_40 = 0.0

    for x, y, focus_mask, _ in loader:
        x = x.to(device, non_blocking=True)
        y = y.to(device, non_blocking=True)
        focus_mask = focus_mask.to(device, non_blocking=True)
        open_mask = 1.0 - x[:, 3:4]

        pred = model(x)
        pred_h = pred[:, 0:1]
        pred_q = pred[:, 1:2]
        true_h = y[:, 0:1]
        true_q = y[:, 1:2]

        diff_h = (pred_h - true_h) * open_mask
        diff_q = (pred_q - true_q) * open_mask

        open_pixels += float(open_mask.sum().item())
        focus_pixels += float(focus_mask.sum().item())
        depth_abs_sum += float(diff_h.abs().sum().item())
        depth_sq_sum += float((diff_h * diff_h).sum().item())
        focus_abs_sum += float((diff_h.abs() * focus_mask).sum().item())
        flux_abs_sum += float(diff_q.abs().sum().item())

        p15 = (pred_h >= 0.15) & (open_mask > 0.5)
        t15 = (true_h >= 0.15) & (open_mask > 0.5)
        inter_15 += float((p15 & t15).sum().item())
        union_15 += float((p15 | t15).sum().item())

        p40 = (pred_h >= 0.40) & (open_mask > 0.5)
        t40 = (true_h >= 0.40) & (open_mask > 0.5)
        inter_40 += float((p40 & t40).sum().item())
        union_40 += float((p40 | t40).sum().item())

    return {
        "depth_mae_cm": (depth_abs_sum / max(1.0, open_pixels)) * 100.0,
        "focus_mae_cm": (focus_abs_sum / max(1.0, focus_pixels)) * 100.0,
        "depth_rmse_cm": ((depth_sq_sum / max(1.0, open_pixels)) ** 0.5) * 100.0,
        "flux_mae_m2s": flux_abs_sum / max(1.0, open_pixels),
        "iou_15cm": inter_15 / max(1.0, union_15),
        "iou_40cm": inter_40 / max(1.0, union_40),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Train FloodResUNet physics surrogate model.")
    parser.add_argument("--data-dir", type=Path, default=resolve_default_data_dir())
    parser.add_argument("--out-dir", type=Path, default=Path(__file__).resolve().parent / "checkpoints")
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--base-ch", type=int, default=32)
    parser.add_argument("--workers", type=int, default=2 if os.name == "nt" else 4)
    parser.add_argument("--amp", action="store_true")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    set_seed(args.seed)
    args.out_dir.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_amp = bool(args.amp and device.type == "cuda")

    train_ds = FloodSurrogateDataset(args.data_dir, "train", augment=True)
    val_ds = FloodSurrogateDataset(args.data_dir, "val", augment=False)
    test_ds = FloodSurrogateDataset(args.data_dir, "test", augment=False)

    pin = device.type == "cuda"
    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=args.workers,
        pin_memory=pin,
        persistent_workers=args.workers > 0,
    )
    val_loader = DataLoader(val_ds, batch_size=args.batch_size, shuffle=False, num_workers=args.workers, pin_memory=pin)
    test_loader = DataLoader(test_ds, batch_size=args.batch_size, shuffle=False, num_workers=args.workers, pin_memory=pin)

    model = FloodResUNet(in_channels=8, out_channels=2, base_ch=args.base_ch).to(device)
    param_count = sum(p.numel() for p in model.parameters())
    print(f"Device: {device} | AMP: {use_amp} | FloodResUNet(base_ch={args.base_ch}) params: {param_count:,}")
    print(f"Dataset splits -> train={len(train_ds)}, val={len(val_ds)}, test={len(test_ds)}")

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs, eta_min=1e-5)
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

    best_score = float("inf")
    best_epoch = -1
    best_val_metrics: dict[str, float] = {}
    ckpt_path = args.out_dir / "best_flood_resunet.pt"
    started = time.perf_counter()

    for epoch in range(1, args.epochs + 1):
        model.train()
        running_loss = 0.0
        steps = 0

        for x, y, focus_mask, _ in train_loader:
            x = x.to(device, non_blocking=True)
            y = y.to(device, non_blocking=True)
            focus_mask = focus_mask.to(device, non_blocking=True)
            open_mask = 1.0 - x[:, 3:4]

            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=use_amp):
                pred = model(x)
                loss, _ = compute_physics_loss(pred, y, open_mask, focus_mask)

            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            scaler.step(optimizer)
            scaler.update()

            running_loss += float(loss.item())
            steps += 1

        scheduler.step()
        val_metrics = evaluate(model, val_loader, device)
        val_score = val_metrics["depth_mae_cm"] + 0.5 * val_metrics["focus_mae_cm"]

        if val_score < best_score:
            best_score = val_score
            best_epoch = epoch
            best_val_metrics = val_metrics
            torch.save(
                {
                    "epoch": epoch,
                    "base_ch": args.base_ch,
                    "param_count": param_count,
                    "model_state": model.state_dict(),
                    "val_metrics": val_metrics,
                },
                ckpt_path,
            )

        if epoch == 1 or epoch % 5 == 0 or epoch == args.epochs:
            elapsed = time.perf_counter() - started
            print(
                f"[Epoch {epoch:03d}/{args.epochs:03d}] train_loss={running_loss / max(1, steps):.4f} | "
                f"val DepthMAE={val_metrics['depth_mae_cm']:.2f}cm | FocusMAE={val_metrics['focus_mae_cm']:.2f}cm | "
                f"IoU@0.15m={val_metrics['iou_15cm']:.3f} | IoU@0.40m={val_metrics['iou_40cm']:.3f} | {elapsed:.1f}s"
            )

    best_ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
    model.load_state_dict(best_ckpt["model_state"])
    test_metrics = evaluate(model, test_loader, device)
    total_sec = time.perf_counter() - started

    summary = {
        "best_epoch": best_epoch,
        "param_count": param_count,
        "base_ch": args.base_ch,
        "train_elapsed_sec": round(total_sec, 1),
        "val_metrics": {k: round(v, 4) for k, v in best_val_metrics.items()},
        "test_metrics": {k: round(v, 4) for k, v in test_metrics.items()},
    }
    with open(args.out_dir / "training_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("\n=== Final Test Evaluation (Best Checkpoint) ===")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
