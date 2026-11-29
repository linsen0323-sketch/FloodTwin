import argparse
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnxruntime.quantization import (
    CalibrationDataReader,
    QuantFormat,
    QuantType,
    quantize_static,
)
from onnxruntime.quantization.shape_inference import quant_pre_process
import torch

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


def resolve_default_out_dir() -> Path:
    here = Path(__file__).resolve().parent
    if len(here.parents) >= 2 and (here.parents[1] / "public").exists():
        return here.parents[1] / "public" / "models"
    sibling_public = here.parent / "AI算法大赛" / "public"
    if sibling_public.exists():
        return sibling_public / "models"
    return here / "exported_models"


class FloodCalibrationReader(CalibrationDataReader):
    def __init__(self, x_path: Path, max_samples: int = 256):
        data = np.load(x_path, mmap_mode="r")
        step = max(1, len(data) // max_samples)
        indices = list(range(0, len(data), step))[:max_samples]
        self.samples = [np.array(data[i : i + 1], dtype=np.float32, copy=True) for i in indices]
        self.enum_samples = iter({"input": s} for s in self.samples)

    def get_next(self):
        return next(self.enum_samples, None)

    def rewind(self):
        self.enum_samples = iter({"input": s} for s in self.samples)


def eval_onnx_full(
    onnx_path: Path,
    x_test: np.ndarray,
    y_test: np.ndarray,
    meta_test: np.ndarray,
    focus_masks: np.ndarray,
    bench_runs: int = 40,
) -> dict[str, float]:
    # Load bytes directly so Windows non-ASCII paths never break ORT C++ file loading
    sess = ort.InferenceSession(onnx_path.read_bytes(), providers=["CPUExecutionProvider"])
    open_pixels = 0.0
    focus_pixels = 0.0
    depth_abs_sum = 0.0
    focus_abs_sum = 0.0
    flux_abs_sum = 0.0
    inter_15 = 0.0
    union_15 = 0.0

    for i in range(len(x_test)):
        xi = np.array(x_test[i : i + 1], dtype=np.float32)
        yi = np.array(y_test[i : i + 1], dtype=np.float32)
        s_idx = int(meta_test[i, 0])
        open_mask = 1.0 - xi[:, 3:4]
        focus_mask = focus_masks[s_idx : s_idx + 1] * open_mask

        pred = sess.run(["output"], {"input": xi})[0]
        diff_h = (pred[:, 0:1] - yi[:, 0:1]) * open_mask
        diff_q = (pred[:, 1:2] - yi[:, 1:2]) * open_mask

        open_pixels += float(open_mask.sum())
        focus_pixels += float(focus_mask.sum())
        depth_abs_sum += float(np.abs(diff_h).sum())
        focus_abs_sum += float((np.abs(diff_h) * focus_mask).sum())
        flux_abs_sum += float(np.abs(diff_q).sum())

        p15 = (pred[:, 0:1] >= 0.15) & (open_mask > 0.5)
        t15 = (yi[:, 0:1] >= 0.15) & (open_mask > 0.5)
        inter_15 += float((p15 & t15).sum())
        union_15 += float((p15 | t15).sum())

    sample_x = np.array(x_test[0:1], dtype=np.float32)
    for _ in range(5):
        sess.run(["output"], {"input": sample_x})
    t0 = time.perf_counter()
    for _ in range(bench_runs):
        sess.run(["output"], {"input": sample_x})
    avg_ms = ((time.perf_counter() - t0) / bench_runs) * 1000.0

    return {
        "depth_mae_cm": round((depth_abs_sum / max(1.0, open_pixels)) * 100.0, 4),
        "focus_mae_cm": round((focus_abs_sum / max(1.0, focus_pixels)) * 100.0, 4),
        "flux_mae_m2s": round(flux_abs_sum / max(1.0, open_pixels), 5),
        "iou_15cm": round(inter_15 / max(1.0, union_15), 4),
        "cpu_ms": round(avg_ms, 2),
        "size_mb": round(onnx_path.stat().st_size / (1024 * 1024), 3),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Export FloodResUNet to FP32 and Static INT8 ONNX.")
    parser.add_argument(
        "--ckpt",
        type=Path,
        default=Path(__file__).resolve().parent / "checkpoints" / "best_flood_resunet.pt",
    )
    parser.add_argument("--data-dir", type=Path, default=resolve_default_data_dir())
    parser.add_argument("--out-dir", type=Path, default=resolve_default_out_dir())
    parser.add_argument(
        "--format",
        choices=["qoperator", "qdq"],
        default="qoperator",
        help="Static INT8 format: qoperator (QLinearConv, fast on WASM CPU) or qdq.",
    )
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    ckpt = torch.load(args.ckpt, map_location="cpu", weights_only=True)
    base_ch = int(ckpt.get("base_ch", 32))
    model = FloodResUNet(in_channels=8, out_channels=2, base_ch=base_ch)
    model.load_state_dict(ckpt["model_state"])
    model.eval()

    # Run ONNX shape inference & static INT8 quantization inside a pure-ASCII temp dir
    # because onnxruntime.quantization C++ shape inference fails on Chinese Windows paths.
    ascii_base = Path(os.environ.get("LOCALAPPDATA", tempfile.gettempdir())) / "Temp"
    ascii_base.mkdir(parents=True, exist_ok=True)
    stage_dir = Path(tempfile.mkdtemp(prefix="floodtwin_onnx_", dir=str(ascii_base)))

    final_fp32_path = args.out_dir / "flood_surrogate_fp32.onnx"
    final_int8_path = args.out_dir / "flood_surrogate_int8.onnx"
    meta_path = args.out_dir / "flood_surrogate_meta.json"

    try:
        stage_fp32 = stage_dir / "flood_surrogate_fp32.onnx"
        stage_prep = stage_dir / "flood_surrogate_prep.onnx"
        stage_int8_full = stage_dir / "flood_surrogate_int8_full.onnx"
        stage_int8_safe = stage_dir / "flood_surrogate_int8_safe.onnx"

        dummy = torch.randn(1, 8, 128, 128, dtype=torch.float32)
        torch.onnx.export(
            model,
            dummy,
            str(stage_fp32),
            input_names=["input"],
            output_names=["output"],
            opset_version=17,
            do_constant_folding=True,
        )
        onnx.checker.check_model(onnx.load_model_from_string(stage_fp32.read_bytes()))

        quant_pre_process(str(stage_fp32), str(stage_prep))

        quant_fmt = QuantFormat.QOperator if args.format == "qoperator" else QuantFormat.QDQ
        x_val_path = args.data_dir / "val_x.npy"

        # 1. Full-graph static INT8 quantization
        quantize_static(
            model_input=str(stage_prep),
            model_output=str(stage_int8_full),
            calibration_data_reader=FloodCalibrationReader(x_val_path, max_samples=256),
            quant_format=quant_fmt,
            activation_type=QuantType.QUInt8,
            weight_type=QuantType.QInt8,
            per_channel=True,
        )

        x_test = np.load(args.data_dir / "test_x.npy", mmap_mode="r")
        y_test = np.load(args.data_dir / "test_y.npy", mmap_mode="r")
        meta_test = np.load(args.data_dir / "test_meta.npy", mmap_mode="r")
        focus_masks = np.load(args.data_dir / "scenario_focus_masks.npy", mmap_mode="r")

        fp32_eval = eval_onnx_full(stage_fp32, x_test, y_test, meta_test, focus_masks)
        int8_eval = eval_onnx_full(stage_int8_full, x_test, y_test, meta_test, focus_masks)
        chosen_src = stage_int8_full
        excluded_final_head = False

        # If full INT8 hurts regression MAE by more than 0.3 cm, keep the final 1x1 regression conv in FP32
        if int8_eval["depth_mae_cm"] - fp32_eval["depth_mae_cm"] > 0.30:
            prep_model = onnx.load_model_from_string(stage_prep.read_bytes())
            last_conv = [n.name for n in prep_model.graph.node if n.op_type == "Conv"][-1:]
            quantize_static(
                model_input=str(stage_prep),
                model_output=str(stage_int8_safe),
                calibration_data_reader=FloodCalibrationReader(x_val_path, max_samples=256),
                quant_format=quant_fmt,
                activation_type=QuantType.QUInt8,
                weight_type=QuantType.QInt8,
                per_channel=True,
                nodes_to_exclude=last_conv,
            )
            safe_eval = eval_onnx_full(stage_int8_safe, x_test, y_test, meta_test, focus_masks)
            if safe_eval["depth_mae_cm"] < int8_eval["depth_mae_cm"]:
                chosen_src = stage_int8_safe
                int8_eval = safe_eval
                excluded_final_head = True

        shutil.copy2(stage_fp32, final_fp32_path)
        shutil.copy2(chosen_src, final_int8_path)
    finally:
        shutil.rmtree(stage_dir, ignore_errors=True)

    meta_out = {
        "modelName": "FloodResUNet-Tiny",
        "baseChannels": base_ch,
        "paramCount": int(ckpt.get("param_count", 0)),
        "quantFormat": args.format,
        "excludedFinalRegressionConv": excluded_final_head,
        "inputShape": [1, 8, 128, 128],
        "outputShape": [1, 2, 128, 128],
        "fp32": fp32_eval,
        "int8": int8_eval,
        "compressionRatio": round(fp32_eval["size_mb"] / max(0.01, int8_eval["size_mb"]), 2),
        "cpuSpeedup": round(fp32_eval["cpu_ms"] / max(0.01, int8_eval["cpu_ms"]), 2),
    }

    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta_out, f, indent=2)

    # Also mirror exported artifacts locally when invoked from a separate training workspace
    local_mirror = Path(__file__).resolve().parent / "exported_models"
    if args.out_dir.resolve() != local_mirror.resolve():
        local_mirror.mkdir(parents=True, exist_ok=True)
        shutil.copy2(final_fp32_path, local_mirror / "flood_surrogate_fp32.onnx")
        shutil.copy2(final_int8_path, local_mirror / "flood_surrogate_int8.onnx")
        shutil.copy2(meta_path, local_mirror / "flood_surrogate_meta.json")

    print("\n=== ONNX FP32 vs Static INT8 Benchmark (Test Split) ===")
    print(f"Saved to: {args.out_dir}")
    print(json.dumps(meta_out, indent=2))


if __name__ == "__main__":
    main()
