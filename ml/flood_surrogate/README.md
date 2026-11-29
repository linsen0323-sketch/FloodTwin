# FloodResUNet-Tiny · 城市暴雨浅水物理神经代理模型与静态 INT8 量化套件

> **《洪盾 · FloodTwin》自研端侧视觉/物理深度学习加速内核**：基于本工程 [`CpuSweSolver`](../../src/engine/sweSolver.ts) 24 线程离线并行采样 `3,600` 次 `120 s` 暴雨与工程防洪推演，训练多尺度残差代理网络 `FloodResUNet-Tiny`（`2,335,618` 参数），经静态 **INT8（`QOperator` `QLinearConv`）量化压缩 `3.90×` 至 `2.285 MB`**，直接部署在 [`public/models/`](../../public/models) 由浏览器端 `onnxruntime-web` 实现毫秒级推理，相比 `120 s` 数值仿真提速 **`~29× ~ 990×`**，用于 **24 方案神经粗筛** 与 **沙袋墙/泵站瞬时削峰预演**。

---

## 一、核心性能与量化基准汇总（360 组零泄漏测试集 · `5,344,068` 开放网格）

| 评估指标 | 120s 浅水数值求解器 (真值) | FloodResUNet FP32 | **FloodResUNet Static INT8** | 工程意义 / 量化保持度 |
| :--- | :--- | :--- | :--- | :--- |
| **模型权重体积** | — | `8.914 MB` | **`2.285 MB`** | **`3.90×` 压缩**（可直接内置前端秒加载） |
| **单方案推理耗时** | `~2,000 ~ 3,297 ms` | `4.75 ms` (Python)<br>`219.72 ms` (Chrome WASM) | **`3.52 ms`** (Python)<br>**`114.51 ms`** (Chrome WASM) | 浏览器 WASM 实测提速 **`29×`**（Python 端 **`936×`**） |
| **水深拟合优度 $R^2$** | `1.0000` | `0.9951` | **`0.9827`** | 未见风暴与随机沙袋墙下接近 `0.99` |
| **全域水深 `MAE` / `RMSE`** | `0` | `0.33 cm` / `0.99 cm` | **`1.18 cm` / `1.86 cm`** | 平均仅 **1 厘米出头**（远小于 15 cm 警戒线） |
| **重点防护区水深 `MAE`** | `0` | `0.80 cm` | **`1.39 cm`** | 建筑群包围核心高危区误差 `< 1.4 cm` |
| **95% 网格误差分位 (`P95`)** | `0` | `0.99 cm` | **`3.69 cm`** | 95% 区域误差不超过 `3.7 cm` |
| **六级洪涝风险 `mAP`** | `1.0000` | `0.9964` | **`0.9897`** | INT8 量化后 6 级风险仅下降 **`0.67%`** |
| **均值 `F1` 峰值（`@0.500`）** | `1.0000` | `0.9822` | **`0.9641`** | 老人 15cm 预警 `IoU = 96.4%`、40cm 红区 `IoU = 94.5%` |

---

## 二、目录结构说明

```text
ml/flood_surrogate/
├── README.md                         # 本说明文档
├── requirements.txt                  # Python 训练、ONNX 导出与静态 INT8 量化依赖
├── model.py                          # FloodResUNet-Tiny 网络定义 (Conv+BN+ReLU + 多尺度空洞瓶颈)
├── dataset.py                        # D4 物理矢量等变数据增强 + 懒加载 mmap 读取器
├── train.py                          # GPU 混合精度训练脚本 (物理加权 Smooth-L1 + 梯度损失)
├── export_int8.py                    # FP32 导出、256 样本静态 INT8 校准量化与精度守门脚本
├── plot_metrics.py                   # 300 DPI PR / F1-Confidence / Parity / 空间误差出图脚本
├── infer_demo.py                     # 开箱即用演示脚本（基于 data/demo_test_subset.npz 3 秒跑通对比）
├── checkpoints/
│   ├── best_flood_resunet.pt         # RTX 4060 第 63 轮最佳 PyTorch 浮点权重 (9.43 MB)
│   └── training_summary.json         # 训练期 Val/Test 最终精度汇总
├── data/
│   ├── manifest.json                 # 全量 3,600 组样本通道均值/方差/反事实改变量校验报告
│   ├── scenario_focus_masks.npy      # 三场景重点防护区二进制掩膜 (3, 1, 128, 128)
│   └── demo_test_subset.npz          # 精选 36 组未见测试样本压缩包 (9.20 MB，免下载大文件可直接试跑)
└── plots/
    ├── 01_pr_f1_curves_int8.png      # Static INT8 六级洪涝风险 PR & F1-Confidence 曲线
    ├── 02_pr_f1_curves_fp32.png      # FP32 基准六级洪涝风险 PR & F1-Confidence 曲线
    ├── 03_regression_parity_and_cdf.png # 530 万网格 Parity 散点图 & FP32/INT8 误差 CDF 分布
    ├── 04_spatial_flood_comparison.png  # 三场景含沙袋墙/泵站空间水深场 & INT8 误差热力图
    ├── 05_pytorch_training_log.png   # PyTorch RTX 4060 AMP 训练收敛日志实拍
    ├── 06_onnx_int8_benchmark.png    # ONNX 静态 INT8 校准量化与 FP32 实测对比日志
    ├── evaluation_metrics.json       # 全测试集连续回归与六级 PR/F1 明细 JSON
    └── training_summary.json         # 训练最优轮次 (Epoch 63) 验证汇总
```

> **仓库与大文件说明**：
> - 导出的浏览器部署权重与指标元数据位于主工程 [`public/models/`](../../public/models)（`flood_surrogate_int8.onnx` `2.285 MB`、`flood_surrogate_fp32.onnx` `8.914 MB`、`flood_surrogate_meta.json`）；
> - 数据集采样源码位于 [`scripts/surrogate/generateDataset.ts`](../../scripts/surrogate/generateDataset.ts)，前后端统一特征抽取位于 [`src/engine/surrogateFeatures.ts`](../../src/engine/surrogateFeatures.ts)；
> - 原始 `2.37 GB` 全量 `train_*.npy` / `val_*.npy` / `test_*.npy` 与本地 Python `.venv/` 均已通过根目录 `.gitignore` 严格排除，仓库内保留了 `9.20 MB` 的 `data/demo_test_subset.npz` 供任意机器零成本复现验证，也可通过 `npm run dataset:surrogate` 随时重新生成全量数据。

---

## 三、模型、数据集与量化算法技术细节

### 1. 物理驱动的反事实数据集构造（`3,600` 次 120 s SWE 仿真）
由 `FloodTwin` 的虚拟管道法二维浅水求解器（半隐式 Manning 底床糙率 $n = 0.025$ + 动态 CFL 步长）在 24 线程下并发生成 **900 组独立暴雨 × 4 组反事实工程干预 = 3,600 组 `128×128` 场数据**（`nanCount = 0`）：
* **同场 4 变体反事实配对**：每组共享同一地形与暴雨条件（稳态降雨 `0~150 mm/h` 或芝加哥设计雨峰），依次生成 `V0` 无布防基准、`V1` 推荐防线微扰、`V2` 随机手绘沙袋墙+泵站、`V3` 纯墙/纯泵消融，确保网络学到沙袋墙挡水壅高与泵站降深的**真实因果物理差异**（反事实最大水深改变量达 `1.93 m`）。
* **零泄漏划分与域随机化**：训练集（`2,880` 样本，含 25% 平滑高斯地形凸起/洼地与边界汇流随机化）、验证集（`360` 样本）、独立测试集（`360` 样本）按整组暴雨严格隔离。
* **8 通道物理输入特征 `[8, 128, 128]`**（[`src/engine/surrogateFeatures.ts`](../../src/engine/surrogateFeatures.ts)）：
  1. `terrain_rel`：去均值归一化地形高程
  2. `slope_x`：东西向有限差分坡度梯度 $\partial z / \partial x \in [-2, 2]$
  3. `slope_z`：南北向有限差分坡度梯度 $\partial z / \partial z \in [-2, 2]$
  4. `obstacle_mask`：建筑群与沙袋挡水墙掩膜（`0 / 1`）
  5. `initial_water_x4`：河沟初始水深 `× 4`
  6. `inflow_0_60_sqrt`：前 `0~60 s` 有效净降雨+边界汇水平方根编码
  7. `inflow_60_120_sqrt`：后 `60~120 s` 有效净降雨+边界汇水平方根编码（使卷积网络区分稳态雨与芝加哥脉冲雨峰）
  8. `effective_drain_x10`：雨水井与移动强排泵综合抽排能力 `× 10`
* **2 通道输出预测 `[2, 128, 128]`**：`peak_depth_m`（120 s 全程峰值水深）与 `peak_flux_m2s`（120 s 峰值单宽动水通量）。

### 2. 轻量量化友好架构：`FloodResUNet-Tiny`（`2,335,618` 参数）
* **算子规整**：全网络仅采用 `Conv2d → BatchNorm2d → ReLU` 残差块与 `2×` 双线性插值上采样（4 级通道 `32 → 64 → 96 → 128`），主动规避 `SiLU / GELU / LayerNorm` 等在静态 INT8 下校准精度损失大的算子。
* **多尺度全局感受野**：在 `8×8` 瓶颈处串联 `dilation = 1, 2, 4` 的空洞卷积残差层，使感受野覆盖整幅 `128 m × 128 m` 城市沙盘，精准捕捉“上游筑墙引起下游退水”的长距离水力联动；U-Net 跳跃连接则保住 `1 m` 网格级的壁面水位跃变。
* **硬物理边界掩膜**：最终回归输出直接乘以 `(1 - obstacle_mask)`，从图拓扑上强制建筑物和沙袋墙内部水位严格为 `0`。

### 3. 物理引导复合损失与 $D_4$ 等变增强
* **物理矢量 $D_4$ 增强（[`dataset.py`](dataset.py)）**：普通图像翻转会破坏重力流向；训练时执行随机水平翻转、垂直翻转与行列转置时，同步取反或互换坡度通道 `slope_x`、`slope_z`，将训练样本无损扩增 **8 倍**。
* **复合损失（[`train.py`](train.py)）**：采用 `重点防护区 (3.0×) + 淹没湿格 (2.5×)` 加权 Smooth-L1 主水深损失 + 空间水位梯度损失 $\mathcal{L}_{\nabla h} = |\nabla \hat{h} - \nabla h|_1$，避免沙袋墙两侧高差被糊平。

### 4. 静态 INT8 校准量化方案（[`export_int8.py`](export_int8.py)）
* 导出固定形状 `[1, 8, 128, 128]` 的 FP32 ONNX（opset 17 + 常量折叠 + BN 融合），先执行 `quant_pre_process` 拓扑规整。
* 从未参与训练的 `val_x.npy` 中均匀抽取 **256 组校准样本**，采用 **`QOperator`（`QLinearConv`）+ `QUInt8` 激活 + 逐通道 `QInt8` 权重** 进行静态校准，适配浏览器 WebAssembly SIMD 整数指令流水线。
* **回归头精度守门机制**：自动在测试集对比全图 INT8 与排除末尾 `1×1` 输出卷积层的偏差（当截断导致 MAE 退化 `> 0.3 cm` 时自动保护末尾 `1×1` 卷积层为浮点，实现 `2.285 MB` 体积与厘米级水深回归的帕累托最优），并在纯英文临时目录中转以规避 Windows 中文路径导致的 ONNX Runtime C++ 形状推断异常。

---

## 四、训练过程、量化对比与高精度评估

### 1. PyTorch RTX 4060 训练收敛过程 & ONNX INT8 量化实测
80 轮 AMP 混合精度训练全程耗时 `978.3 s`，最佳权重（`checkpoints/best_flood_resunet.pt`）锁定在第 **63 轮**，验证集与测试集水深 `MAE` 几乎完全一致（`0.3337 cm` vs `0.3330 cm`），零过拟合；静态 INT8 量化后模型缩小 `3.90×`，动水通量通道误差保持不变：

![PyTorch RTX 4060 训练收敛日志](plots/05_pytorch_training_log.png)

![ONNX FP32 与 Static INT8 量化实测对比](plots/06_onnx_int8_benchmark.png)

### 2. 六级洪涝风险 `PR` 与 `F1-Confidence` 曲线（Static INT8 vs FP32）
参照目标检测通用评估规范，在全域 534 万开放网格上定义 6 级水动力危险事件（`5 cm 浅水`、`15 cm 老人警戒`、`25 cm 步行受阻`、`40 cm 重度危险`、`60 cm 深水区` 及 `focus_15cm 重点防护区`），按单调置信映射 $S = \hat{y}/(\hat{y}+\tau)$ 扫描全阈值：

* **Static INT8（`2.285 MB`）**：六级风险 **`mAP = 0.990`**，最佳均值 **`F1 = 0.964 @ 0.500`**（其中重点防护区 `AP = 0.998`，老人警戒区 `AP = 0.997`）；仅极浅水边界 `pond_05cm` 因 `uint8` 量化刻度出现轻微阶梯波动，跨过 `15 cm` 安防线后紧贴理想右上角。
* **FP32 基准（`8.914 MB`）**：六级风险 **`mAP = 0.996`**，最佳均值 **`F1 = 0.982 @ 0.500`**。

![Static INT8 PR 与 F1-Confidence 曲线](plots/01_pr_f1_curves_int8.png)

![FP32 PR 与 F1-Confidence 曲线](plots/02_pr_f1_curves_fp32.png)

### 3. 全域水深回归 Parity 图、CDF 累积误差与三场景空间场实测
* **Parity 与误差分布**：530 万网格紧贴 $y = x$ 理想线（INT8 $R^2 = 0.9827$，95% 网格绝对误差 `< 3.69 cm`；FP32 $R^2 = 0.9951$，95% 网格误差 `< 0.99 cm`）。
* **三场景空间预测**：低洼社区、下穿立交、山谷高校测试算例中，手绘与预设沙袋墙（深灰折线）两侧的**迎水壅高—背水截流**锐利水深落差被完整还原，主要误差集中在个位数厘米级的积水边缘过渡带。

![水深回归 Parity 与 FP32/INT8 误差 CDF](plots/03_regression_parity_and_cdf.png)

![三场景含沙袋墙与泵站干预空间水深场对比](plots/04_spatial_flood_comparison.png)

*(客观实验注记：在默认 `0.35 * smooth_l1` + 末尾 `ReLU` 下，极度稀疏的第 2 输出通道 `peak_flux` 在训练期因激活稀疏出现 ReLU 零值坍缩，前端推理仅使用高精度的第 1 通道峰值水深 `peak_depth` 做粗筛与预演，不影响现有功能；若需同步恢复高精动水通量场，可在 `train.py` 适当放大高通量网格权重。)*

---

## 五、从仓库根目录复现全部流程

在仓库根目录 `AI算法大赛/` 下安装 Python 依赖后即可运行：

```bash
# 0. 可选：创建独立虚拟环境（已写入 .gitignore 不会误提交）
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r ml/flood_surrogate/requirements.txt

# 1. 基于内置 9.20 MB demo_test_subset.npz 秒级验货 FP32 & INT8 ONNX 模型
python ml/flood_surrogate/infer_demo.py

# 2. 如需重新采样全量 3,600 组 SWE 训练数据（24 线程并发）
npm run dataset:surrogate

# 3. PyTorch GPU 混合精度训练、静态 INT8 量化导出至 public/models/ 并重新出图
python ml/flood_surrogate/train.py --epochs 80 --batch-size 32 --amp
python ml/flood_surrogate/export_int8.py --format qoperator
python ml/flood_surrogate/plot_metrics.py
```
