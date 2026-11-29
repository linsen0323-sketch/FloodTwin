import json
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort


def resolve_paths() -> tuple[Path, Path]:
    here = Path(__file__).resolve().parent
    npz_candidates = [
        here / "data" / "demo_test_subset.npz",
        here.parent / "AI算法大赛" / "ml" / "flood_surrogate" / "data" / "demo_test_subset.npz",
    ]
    npz_path = next((p for p in npz_candidates if p.exists()), npz_candidates[0])

    model_dirs = [
        here / "exported_models",
        here.parents[1] / "public" / "models" if len(here.parents) >= 2 else here / "exported_models",
        here.parent / "AI算法大赛" / "public" / "models",
    ]
    models_dir = next((d for d in model_dirs if (d / "flood_surrogate_int8.onnx").exists()), model_dirs[0])
    return npz_path, models_dir


def eval_demo_model(
    onnx_path: Path,
    x: np.ndarray,
    y: np.ndarray,
    meta: np.ndarray,
    focus_masks: np.ndarray,
) -> dict[str, float]:
    sess = ort.InferenceSession(onnx_path.read_bytes(), providers=["CPUExecutionProvider"])
    in_name = sess.get_inputs()[0].name
    out_name = sess.get_outputs()[0].name

    open_mask = x[:, 3] < 0.5
    preds = np.empty((len(x), 2, 128, 128), dtype=np.float32)

    # Warmup
    for _ in range(3):
        sess.run([out_name], {in_name: x[0:1]})

    t0 = time.perf_counter()
    for i in range(len(x)):
        preds[i] = sess.run([out_name], {in_name: x[i : i + 1]})[0][0]
    avg_ms = ((time.perf_counter() - t0) / max(1, len(x))) * 1000.0

    p_h = preds[:, 0][open_mask]
    t_h = y[:, 0][open_mask]
    mae_cm = float(np.mean(np.abs(p_h - t_h)) * 100.0)
    ss_res = float(np.sum((t_h - p_h) ** 2))
    ss_tot = float(np.sum((t_h - np.mean(t_h)) ** 2))
    r2 = 1.0 - ss_res / max(1e-12, ss_tot)

    focus_err = 0.0
    focus_cnt = 0.0
    for i in range(len(x)):
        s_idx = int(meta[i, 0])
        fm = (focus_masks[s_idx, 0] > 0.5) & open_mask[i]
        focus_err += float(np.abs(preds[i, 0][fm] - y[i, 0][fm]).sum())
        focus_cnt += float(fm.sum())
    focus_mae_cm = (focus_err / max(1.0, focus_cnt)) * 100.0

    p15 = p_h >= 0.15
    t15 = t_h >= 0.15
    iou_15 = float(np.sum(p15 & t15) / max(1, np.sum(p15 | t15)))

    return {
        "size_mb": round(onnx_path.stat().st_size / (1024 * 1024), 3),
        "cpu_ms": round(avg_ms, 2),
        "depth_mae_cm": round(mae_cm, 3),
        "focus_mae_cm": round(focus_mae_cm, 3),
        "r2": round(r2, 5),
        "iou_15cm": round(iou_15, 4),
    }


def main() -> None:
    npz_path, models_dir = resolve_paths()
    if not npz_path.exists():
        raise FileNotFoundError(f"Demo dataset not found: {npz_path}")

    bundle = np.load(npz_path)
    x = np.array(bundle["x"], dtype=np.float32)
    y = np.array(bundle["y"], dtype=np.float32)
    meta = np.array(bundle["meta"], dtype=np.int32)
    focus_masks = np.array(bundle["scenario_focus_masks"], dtype=np.float32)

    fp32_path = models_dir / "flood_surrogate_fp32.onnx"
    int8_path = models_dir / "flood_surrogate_int8.onnx"

    results = {
        "demoSamples": int(len(x)),
        "modelsDir": str(models_dir),
        "int8": eval_demo_model(int8_path, x, y, meta, focus_masks),
    }
    if fp32_path.exists():
        results["fp32"] = eval_demo_model(fp32_path, x, y, meta, focus_masks)
        results["compressionRatio"] = round(
            results["fp32"]["size_mb"] / max(0.01, results["int8"]["size_mb"]), 2
        )
        results["vsNumericSweSpeedup"] = round(3297.4 / max(0.01, results["int8"]["cpu_ms"]), 1)

    print("=== FloodResUNet-Tiny Standalone ONNX Demo Evaluation ===")
    print(json.dumps(results, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
