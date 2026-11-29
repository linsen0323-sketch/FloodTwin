import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import onnxruntime as ort


plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimSun", "SimHei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False
plt.rcParams["figure.dpi"] = 300


CLASSES = [
    ("pond_05cm (h ≥ 0.05 m)", 0, 0.05, "all"),
    ("elderly_15cm (h ≥ 0.15 m)", 0, 0.15, "all"),
    ("wading_25cm (h ≥ 0.25 m)", 0, 0.25, "all"),
    ("danger_40cm (h ≥ 0.40 m)", 0, 0.40, "all"),
    ("deep_60cm (h ≥ 0.60 m)", 0, 0.60, "all"),
    ("focus_15cm (重点区 h ≥ 0.15 m)", 0, 0.15, "focus"),
]

TAB_COLORS = [
    "#1f77b4",
    "#ff7f0e",
    "#2ca02c",
    "#d62728",
    "#9467bd",
    "#8c564b",
]


def run_inference(onnx_path: Path, x_test: np.ndarray) -> np.ndarray:
    sess = ort.InferenceSession(onnx_path.read_bytes(), providers=["CPUExecutionProvider"])
    in_name = sess.get_inputs()[0].name
    out_name = sess.get_outputs()[0].name
    preds = np.empty((len(x_test), 2, 128, 128), dtype=np.float32)
    for i in range(len(x_test)):
        xi = np.array(x_test[i : i + 1], dtype=np.float32)
        preds[i] = sess.run([out_name], {in_name: xi})[0][0]
    return preds


def compute_continuous_metrics(
    pred: np.ndarray,
    true_y: np.ndarray,
    open_mask: np.ndarray,
    focus_masks: np.ndarray,
    meta_test: np.ndarray,
) -> dict:
    p_h = pred[:, 0][open_mask]
    t_h = true_y[:, 0][open_mask]
    p_q = pred[:, 1][open_mask]
    t_q = true_y[:, 1][open_mask]

    err_h = np.abs(p_h - t_h)
    mae_cm = float(np.mean(err_h) * 100.0)
    rmse_cm = float(np.sqrt(np.mean((p_h - t_h) ** 2)) * 100.0)
    ss_res = float(np.sum((t_h - p_h) ** 2))
    ss_tot = float(np.sum((t_h - np.mean(t_h)) ** 2))
    r2 = 1.0 - ss_res / max(1e-12, ss_tot)
    p90_cm, p95_cm, p99_cm = [float(x * 100.0) for x in np.percentile(err_h, [90, 95, 99])]

    # Focus-zone MAE across test scenarios
    focus_err_sum = 0.0
    focus_cnt = 0.0
    for i in range(len(pred)):
        s_idx = int(meta_test[i, 0])
        fm = (focus_masks[s_idx, 0] > 0.5) & open_mask[i]
        focus_err_sum += float(np.abs(pred[i, 0][fm] - true_y[i, 0][fm]).sum())
        focus_cnt += float(fm.sum())
    focus_mae_cm = (focus_err_sum / max(1.0, focus_cnt)) * 100.0

    ious = {}
    for thr in (0.05, 0.15, 0.25, 0.40, 0.60):
        pm = p_h >= thr
        tm = t_h >= thr
        ious[f"iou_{int(round(thr * 100)):02d}cm"] = float(np.sum(pm & tm) / max(1, np.sum(pm | tm)))

    flux_mae = float(np.mean(np.abs(p_q - t_q)))
    return {
        "depth_mae_cm": round(mae_cm, 4),
        "focus_mae_cm": round(focus_mae_cm, 4),
        "depth_rmse_cm": round(rmse_cm, 4),
        "r2": round(r2, 5),
        "p90_err_cm": round(p90_cm, 4),
        "p95_err_cm": round(p95_cm, 4),
        "p99_err_cm": round(p99_cm, 4),
        "flux_mae_m2s": round(flux_mae, 5),
        "err_h_cm_sample": err_h * 100.0,
        "ious": {k: round(v, 4) for k, v in ious.items()},
    }


def compute_pr_f1_curves(
    pred: np.ndarray,
    true_y: np.ndarray,
    open_mask: np.ndarray,
    focus_masks: np.ndarray,
    meta_test: np.ndarray,
) -> dict:
    bins = np.linspace(0.0, 1.0, 1001)
    conf_axis = bins[:-1]
    recall_grid = np.linspace(0.0, 1.0, 500)

    focus_open_mask = np.zeros_like(open_mask, dtype=bool)
    for i in range(len(pred)):
        s_idx = int(meta_test[i, 0])
        focus_open_mask[i] = (focus_masks[s_idx, 0] > 0.5) & open_mask[i]

    class_results = []
    mean_pr = np.zeros_like(recall_grid)
    mean_f1 = np.zeros_like(conf_axis)

    for label, ch, tau, region in CLASSES:
        region_mask = focus_open_mask if region == "focus" else open_mask
        p_vals = np.maximum(0.0, pred[:, ch][region_mask])
        t_vals = true_y[:, ch][region_mask]
        gt = t_vals >= tau
        pos_total = int(np.sum(gt))
        score = np.clip(p_vals / (p_vals + tau), 0.0, 0.999999)

        tp_hist, _ = np.histogram(score[gt], bins=bins)
        fp_hist, _ = np.histogram(score[~gt], bins=bins)

        tp = np.cumsum(tp_hist[::-1])[::-1]
        fp = np.cumsum(fp_hist[::-1])[::-1]
        denom = tp + fp
        precision = np.where(denom > 0, tp / np.maximum(1, denom), 1.0)
        recall = tp / max(1, pos_total)
        pr_sum = precision + recall
        f1 = np.where(pr_sum > 0, 2.0 * precision * recall / np.maximum(1e-12, pr_sum), 0.0)

        # Build monotonic recall-precision points for AP calculation (as conf goes high -> low)
        rec_asc = np.concatenate(([0.0], recall[::-1], [1.0]))
        pre_asc = np.concatenate(([1.0], precision[::-1], [pos_total / max(1, len(gt))]))
        pre_env = pre_asc.copy()
        for k in range(len(pre_env) - 2, -1, -1):
            pre_env[k] = max(pre_env[k], pre_env[k + 1])

        ap = float(np.sum((rec_asc[1:] - rec_asc[:-1]) * pre_env[1:]))
        pr_interp = np.interp(recall_grid, rec_asc, pre_env)

        mean_pr += pr_interp
        mean_f1 += f1
        class_results.append({
            "label": label,
            "tau": tau,
            "positive_pixels": pos_total,
            "ap": round(ap, 4),
            "pr_interp": pr_interp,
            "f1": f1,
            "peak_f1": round(float(np.max(f1)), 4),
            "peak_conf": round(float(conf_axis[int(np.argmax(f1))]), 3),
        })

    n_cls = len(CLASSES)
    mean_pr /= n_cls
    mean_f1 /= n_cls
    map_score = float(np.mean([c["ap"] for c in class_results]))
    best_f1_idx = int(np.argmax(mean_f1))
    best_f1 = float(mean_f1[best_f1_idx])
    best_conf = float(conf_axis[best_f1_idx])

    return {
        "conf_axis": conf_axis,
        "recall_grid": recall_grid,
        "classes": class_results,
        "mean_pr": mean_pr,
        "mean_f1": mean_f1,
        "mAP": round(map_score, 4),
        "peak_f1": round(best_f1, 4),
        "peak_f1_conf": round(best_conf, 3),
    }


def render_pr_f1_figure(curves: dict, title_prefix: str, out_path: Path) -> None:
    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(7.6, 8.8))

    recall_grid = curves["recall_grid"]
    conf_axis = curves["conf_axis"]

    for idx, cls_info in enumerate(curves["classes"]):
        color = TAB_COLORS[idx % len(TAB_COLORS)]
        ax1.plot(
            recall_grid,
            cls_info["pr_interp"],
            linewidth=1.15,
            color=color,
            label=f"{cls_info['label']} {cls_info['ap']:.3f}",
        )
    ax1.plot(
        recall_grid,
        curves["mean_pr"],
        linewidth=2.6,
        color="#0000FF",
        label=f"all classes {curves['mAP']:.3f} mAP",
    )
    ax1.set_xlim(0.0, 1.0)
    ax1.set_ylim(0.0, 1.02)
    ax1.set_xlabel("Recall", fontsize=10.5)
    ax1.set_ylabel("Precision", fontsize=10.5)
    ax1.set_title(f"Precision-Recall Curve · {title_prefix}", fontsize=11.5, pad=8)
    ax1.grid(True, linestyle=":", alpha=0.45)
    ax1.legend(
        bbox_to_anchor=(1.02, 1.0),
        loc="upper left",
        fontsize=8.2,
        frameon=True,
        facecolor="white",
        edgecolor="#CBD5E1",
    )

    for idx, cls_info in enumerate(curves["classes"]):
        color = TAB_COLORS[idx % len(TAB_COLORS)]
        ax2.plot(
            conf_axis,
            cls_info["f1"],
            linewidth=1.15,
            color=color,
            label=cls_info["label"].split(" ")[0],
        )
    ax2.plot(
        conf_axis,
        curves["mean_f1"],
        linewidth=2.6,
        color="#0000FF",
        label=f"all classes {curves['peak_f1']:.3f} at {curves['peak_f1_conf']:.3f}",
    )
    ax2.axvline(curves["peak_f1_conf"], color="#64748B", linestyle="--", linewidth=0.9, alpha=0.6)
    ax2.set_xlim(0.0, 1.0)
    ax2.set_ylim(0.0, 1.02)
    ax2.set_xlabel(r"Confidence  $[S = \hat{y}\,/\,(\hat{y} + \tau)]$", fontsize=10.5)
    ax2.set_ylabel("F1", fontsize=10.5)
    ax2.set_title(f"F1-Confidence Curve · {title_prefix}", fontsize=11.5, pad=8)
    ax2.grid(True, linestyle=":", alpha=0.45)
    ax2.legend(
        bbox_to_anchor=(1.02, 1.0),
        loc="upper left",
        fontsize=8.2,
        frameon=True,
        facecolor="white",
        edgecolor="#CBD5E1",
    )

    fig.tight_layout()
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)


def render_parity_and_cdf(
    pred_fp32: np.ndarray,
    pred_int8: np.ndarray,
    true_y: np.ndarray,
    open_mask: np.ndarray,
    fp32_m: dict,
    int8_m: dict,
    out_path: Path,
) -> None:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.4, 4.8))

    t_h = true_y[:, 0][open_mask]
    p_h_int8 = pred_int8[:, 0][open_mask]

    # Subsample cleanly up to 350,000 pixels for fast crisp log-density hexbin
    rng = np.random.default_rng(42)
    idx = rng.choice(len(t_h), size=min(350_000, len(t_h)), replace=False)
    hb = ax1.hexbin(
        t_h[idx],
        p_h_int8[idx],
        gridsize=75,
        bins="log",
        cmap="Blues",
        mincnt=1,
    )
    max_val = min(2.0, float(np.percentile(t_h, 99.95)))
    ax1.plot([0, max_val], [0, max_val], "r--", linewidth=1.6, label="y = x 理想基准线")
    ax1.set_xlim(0, max_val)
    ax1.set_ylim(0, max_val)
    ax1.set_xlabel("2D SWE 物理真值水深 (m)", fontsize=10.5)
    ax1.set_ylabel("FloodResUNet INT8 预测水深 (m)", fontsize=10.5)
    ax1.set_title("Test 集全域水深回归 Parity 图 (530 万+ 网格单元)", fontsize=11)
    ax1.grid(True, linestyle=":", alpha=0.45)
    ax1.legend(loc="lower right", fontsize=8.8)
    cb = fig.colorbar(hb, ax=ax1, pad=0.02)
    cb.set_label("log10(网格计数)", fontsize=8.5)

    info_text = (
        f"FP32: R² = {fp32_m['r2']:.4f} | MAE = {fp32_m['depth_mae_cm']:.2f} cm\n"
        f"INT8: R² = {int8_m['r2']:.4f} | MAE = {int8_m['depth_mae_cm']:.2f} cm"
    )
    ax1.text(
        0.04,
        0.95,
        info_text,
        transform=ax1.transAxes,
        va="top",
        fontsize=8.6,
        bbox=dict(boxstyle="round,pad=0.35", facecolor="white", edgecolor="#94A3B8", alpha=0.92),
    )

    # Error CDF curve comparing FP32 vs INT8
    grid_cm = np.linspace(0.0, 8.0, 400)
    err_fp32 = np.sort(fp32_m["err_h_cm_sample"])
    err_int8 = np.sort(int8_m["err_h_cm_sample"])
    cdf_fp32 = np.searchsorted(err_fp32, grid_cm, side="right") / len(err_fp32)
    cdf_int8 = np.searchsorted(err_int8, grid_cm, side="right") / len(err_int8)

    ax2.plot(grid_cm, cdf_fp32 * 100.0, linewidth=2.2, color="#0A66E6", label=f"FP32 (8.91 MB) · P95={fp32_m['p95_err_cm']:.2f} cm")
    ax2.plot(grid_cm, cdf_int8 * 100.0, linewidth=2.2, color="#14805A", label=f"Static INT8 (2.28 MB) · P95={int8_m['p95_err_cm']:.2f} cm")
    ax2.axhline(90.0, color="#64748B", linestyle="--", linewidth=0.9, alpha=0.65)
    ax2.axhline(95.0, color="#D97706", linestyle="--", linewidth=0.9, alpha=0.75)
    ax2.text(7.85, 90.5, "90%", ha="right", va="bottom", fontsize=8.2, color="#475569")
    ax2.text(7.85, 95.5, "95%", ha="right", va="bottom", fontsize=8.2, color="#B45309")
    ax2.set_xlim(0.0, 8.0)
    ax2.set_ylim(0.0, 101.0)
    ax2.set_xlabel(r"单网格绝对水深误差 $|\hat{y} - y|$ (cm)", fontsize=10.5)
    ax2.set_ylabel("累计网格占比 (%)", fontsize=10.5)
    ax2.set_title("FP32 vs Static INT8 水深误差累积分布 (CDF)", fontsize=11)
    ax2.grid(True, linestyle=":", alpha=0.45)
    ax2.legend(loc="lower right", fontsize=8.8)

    fig.tight_layout()
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)


def render_spatial_comparison(
    x_test: np.ndarray,
    true_y: np.ndarray,
    pred_fp32: np.ndarray,
    pred_int8: np.ndarray,
    meta_test: np.ndarray,
    out_path: Path,
) -> None:
    scenario_titles = [
        "场景 01 · 老旧低洼社区与养老院",
        "场景 02 · 城市下穿立交与地铁口",
        "场景 03 · 山谷高校校区与教学楼",
    ]
    chosen_indices = []
    for s_idx in range(3):
        candidates = np.where((meta_test[:, 0] == s_idx) & (meta_test[:, 2] >= 1))[0]
        # Pick engineered sample with largest peak flood depth
        best_i = int(candidates[np.argmax([np.max(true_y[k, 0]) for k in candidates])])
        chosen_indices.append(best_i)

    fig, axes = plt.subplots(3, 4, figsize=(13.2, 9.6))
    col_titles = [
        "2D SWE 物理真值水深 (m)",
        "FloodResUNet FP32 预测 (m)",
        "FloodResUNet INT8 预测 (m)",
        "INT8 绝对误差 |Δh| (cm)",
    ]

    for row_idx, sample_idx in enumerate(chosen_indices):
        obs = x_test[sample_idx, 3] > 0.5
        t_h = np.ma.masked_where(obs, true_y[sample_idx, 0])
        p_fp = np.ma.masked_where(obs, np.maximum(0.0, pred_fp32[sample_idx, 0]))
        p_i8 = np.ma.masked_where(obs, np.maximum(0.0, pred_int8[sample_idx, 0]))
        err_cm = np.ma.masked_where(obs, np.abs(pred_int8[sample_idx, 0] - true_y[sample_idx, 0]) * 100.0)
        vmax_h = max(0.6, float(np.percentile(true_y[sample_idx, 0][~obs], 99.5)))

        cmap_depth = plt.get_cmap("YlGnBu").copy()
        cmap_depth.set_bad(color="#2D3748")
        cmap_err = plt.get_cmap("OrRd").copy()
        cmap_err.set_bad(color="#2D3748")

        panels = [
            (t_h, cmap_depth, 0.0, vmax_h),
            (p_fp, cmap_depth, 0.0, vmax_h),
            (p_i8, cmap_depth, 0.0, vmax_h),
            (err_cm, cmap_err, 0.0, 12.0),
        ]

        for col_idx, (field, cmap, vmin, vmax) in enumerate(panels):
            ax = axes[row_idx, col_idx]
            im = ax.imshow(field, cmap=cmap, vmin=vmin, vmax=vmax, interpolation="nearest")
            ax.set_xticks([])
            ax.set_yticks([])
            if row_idx == 0:
                ax.set_title(col_titles[col_idx], fontsize=10.2, pad=6)
            if col_idx == 0:
                ax.set_ylabel(scenario_titles[row_idx], fontsize=9.2)
            cb = fig.colorbar(im, ax=ax, fraction=0.046, pad=0.03)
            cb.ax.tick_params(labelsize=7.5)

    fig.suptitle(
        "Test 集三场景含沙袋墙/泵站干预空间水深场对比 (深灰块 = 建筑与沙袋挡水墙)",
        fontsize=12.5,
        y=0.995,
    )
    fig.tight_layout(rect=[0, 0, 1, 0.975])
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)


def resolve_default_data_dir() -> Path:
    here = Path(__file__).resolve().parent
    local_data = here / "data"
    if (local_data / "test_x.npy").exists():
        return local_data
    sibling_data = here.parent / "AI算法大赛" / "ml" / "flood_surrogate" / "data"
    if (sibling_data / "test_x.npy").exists():
        return sibling_data
    return local_data


def resolve_default_models_dir() -> Path:
    here = Path(__file__).resolve().parent
    if (here / "exported_models" / "flood_surrogate_int8.onnx").exists():
        return here / "exported_models"
    if len(here.parents) >= 2 and (here.parents[1] / "public" / "models" / "flood_surrogate_int8.onnx").exists():
        return here.parents[1] / "public" / "models"
    return here.parent / "AI算法大赛" / "public" / "models"


def resolve_default_plots_dir() -> Path:
    here = Path(__file__).resolve().parent
    if (here / "图片").exists():
        return here / "图片"
    return here / "plots"


def main() -> None:
    here = Path(__file__).resolve().parent
    data_dir = resolve_default_data_dir()
    models_dir = resolve_default_models_dir()
    plots_dir = resolve_default_plots_dir()
    plots_dir.mkdir(parents=True, exist_ok=True)

    x_test = np.load(data_dir / "test_x.npy", mmap_mode="r")
    y_test = np.load(data_dir / "test_y.npy", mmap_mode="r")
    meta_test = np.load(data_dir / "test_meta.npy", mmap_mode="r")
    focus_masks = np.load(data_dir / "scenario_focus_masks.npy", mmap_mode="r")
    open_mask = x_test[:, 3] < 0.5

    print("Running FP32 and Static INT8 ONNX inference over all 360 test rollouts...")
    pred_fp32 = run_inference(models_dir / "flood_surrogate_fp32.onnx", x_test)
    pred_int8 = run_inference(models_dir / "flood_surrogate_int8.onnx", x_test)

    fp32_reg = compute_continuous_metrics(pred_fp32, y_test, open_mask, focus_masks, meta_test)
    int8_reg = compute_continuous_metrics(pred_int8, y_test, open_mask, focus_masks, meta_test)

    fp32_curves = compute_pr_f1_curves(pred_fp32, y_test, open_mask, focus_masks, meta_test)
    int8_curves = compute_pr_f1_curves(pred_int8, y_test, open_mask, focus_masks, meta_test)

    render_pr_f1_figure(
        int8_curves,
        "FloodResUNet-Tiny Static INT8 (Test 集 360 组 · 128×128)",
        plots_dir / "01_pr_f1_curves_int8.png",
    )
    render_pr_f1_figure(
        fp32_curves,
        "FloodResUNet-Tiny FP32 (Test 集 360 组 · 128×128)",
        plots_dir / "02_pr_f1_curves_fp32.png",
    )
    render_parity_and_cdf(
        pred_fp32,
        pred_int8,
        y_test,
        open_mask,
        fp32_reg,
        int8_reg,
        plots_dir / "03_regression_parity_and_cdf.png",
    )
    render_spatial_comparison(
        x_test,
        y_test,
        pred_fp32,
        pred_int8,
        meta_test,
        plots_dir / "04_spatial_flood_comparison.png",
    )

    def pack_summary(reg: dict, crv: dict) -> dict:
        clean_reg = {k: v for k, v in reg.items() if k != "err_h_cm_sample"}
        return {
            **clean_reg,
            "mAP_hazard_6cls": crv["mAP"],
            "peak_f1": crv["peak_f1"],
            "peak_f1_conf": crv["peak_f1_conf"],
            "classes": [
                {
                    "label": c["label"],
                    "ap": c["ap"],
                    "peak_f1": c["peak_f1"],
                    "peak_conf": c["peak_conf"],
                    "positive_pixels": c["positive_pixels"],
                }
                for c in crv["classes"]
            ],
        }

    report = {
        "testSamples": int(len(x_test)),
        "openGridCells": int(np.sum(open_mask)),
        "fp32": pack_summary(fp32_reg, fp32_curves),
        "int8": pack_summary(int8_reg, int8_curves),
    }

    with open(plots_dir / "evaluation_metrics.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)

    print("=== FloodResUNet Test-Set Quantitative Summary ===")
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
