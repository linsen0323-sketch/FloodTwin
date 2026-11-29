# 洪盾 · FloodTwin（2026 Qoder 高校创造力大赛 · Hack4Good）

> **面向社区应急指挥员、市政防汛管理与教育交通部门的「物理感知 AI 智能体 × WebGPU 二维浅水方程」三维地质剖面防汛推演与帕累托决策沙盘**  
> **在线体验**：[https://floodtwin-a7modoxh3xq.qoder.zone/](https://floodtwin-a7modoxh3xq.qoder.zone/) · **开源仓库**：[https://github.com/linsen0323-sketch/FloodTwin](https://github.com/linsen0323-sketch/FloodTwin) · **演示视频**：[https://www.bilibili.com/video/BV1M81jzoE7v/](https://www.bilibili.com/video/BV1M81jzoE7v/)

![洪盾 FloodTwin 三维防汛推演与 AI 指挥沙盘](docs/images/07-qoder-final-liquid-glass-publish.png)

---

## 核心技术架构与功能模块

| 模块 | 核心实现 | 关键工程特性 |
| :--- | :--- | :--- |
| **流体物理内核** | `128 × 128`（`16,384` 计算单元）虚拟管道二维浅水方程（2D SWE） | **WebGPU WGSL Compute + CPU TypedArray** 双后端等价内核；**半隐式 Manning 底床糙率**（`n = 0.025`）与动态 CFL 自适应；恒定雨强 & 芝加哥设计雨峰脉冲；Defra/EA `FD2321` 人员涉水危险度 `HR = h(v+0.5)+DF` |
| **多智能体疏散核** | `360` 异构智能体双势场（Eikonal / Dijkstra）Web Worker 并发求解 | 按场景映射弱势群体（低洼社区 **老人** / 下穿立交 **弱势乘客** / 山谷高校 **弱势师生**）；`0.15m` 涉水预警与 `0.25m` 失稳重路由 |
| **洪盾 AI 应急指挥官** | **寻优方案 · 病灶 · 对话** 三合一交互指挥舱 | **INT8 神经代理（`FloodResUNet-Tiny`, `2.28 MB`）24 方案毫秒初筛 + 多 Worker `120 s` 浅水精算帕累托寻优**（非公式估算，剔除无正收益方案）+ 悬停 3D 全息蓝图预演；空间病灶浮标一键定位；ReAct 工具链调度；`/functions/v1/app` 云端双模网关 |
| **数值基准与验证** | 内置 + CLI 可复现水动力验证套件（`npm run validate`） | 60s 变地形静水 C-property（`5.07×10⁻⁷ m`）、斜坡质量守恒（`4.77×10⁻⁸`）、1D 湿床 Stoker 溃坝解析解（`L1 = 13.53% ≤ 15%`）及浏览器 WebGPU 一致性检验 |
| **端侧 INT8 神经代理** | 自训 [`FloodResUNet-Tiny`](ml/flood_surrogate/README.md)（`2.34M` 参数 · `2.285 MB` INT8 ONNX） | `24` 线程采样 3,600 次 120s 物理推演训练；`onnxruntime-web` 浏览器实测 `114.5 ms`（提速 `29×`）、测试集 `MAE = 1.18 cm`、六级风险 `mAP = 0.990`，驱动 24 方案毫秒粗筛与实时布防削峰预演 |
| **三维数字孪生沙盘** | Three.js 日间写实建筑群 × 博物馆级四层地质剖面底座 | 跨渠桥梁与涉水双闪车辆、干堤泵车、1,200 束动态水文荧光示踪流线、实时激光 **水力断面** 切片、**实景 / 白模 / 热力** 秒切 |
| **科学评估闭环** | 五幕全自动 **一键演练** × 同参数 A/B 复演 × 离线评估报告 | 同一降雨过程与初值下 `锁定基准 → 布防 → 同参数复演`，量化受困人数、重点区峰值水深与危险占比降幅，一键导出含现场截图的 HTML/PDF 报告 |

---

## 全程基于 Qoder 的 4 阶段研发演进实录

本项目从零起步，全程在 **Qoder** 中完成架构规划、WGSL 着色器排错、多线程势场联调、交互美学精修与 **Qoder Sites** 一键托管发布。

### 阶段 1 · 基于 `sites:sites-building` 从零构建 2D SWE 双后端物理底座

通过 Qoder 初始化纯静态 + 云函数双栖工程结构，落地 `128 × 128` 二维浅水方程 CPU / WebGPU 计算引擎。期间 Qoder 自主核验跨后端数值一致性（同一暴雨算例水深差约 `1.0 × 10⁻⁷ m`），并在发现薄水层速度放大导致步数激增后，引入干床正则化把极端暴雨 CFL 子步由 `1,226` 压降至 `531`，跑出 `300 FPS / 2.90 ms/step` 的首个暗色指挥舱 MVP。

| Qoder 初始化工程与双引擎落地 | 数值误差校验与 CFL 子步收敛优化 | 阶段 1 暗色风暴指挥舱 MVP (`300 FPS`) |
| :---: | :---: | :---: |
| ![阶段 1 Qoder 初始化](docs/images/01-qoder-phase1-init.png) | ![阶段 1 CFL 优化](docs/images/02-qoder-phase1-cfl-opt.png) | ![阶段 1 MVP 界面](docs/images/03-phase1-mvp-storm.png) |

### 阶段 2 · Qoder 分屏实时联调 `360` 多智能体与三场景扩展

在 Qoder 编程视图与内置实时浏览器并行联调，完成 Web Worker 异步双势场更新（单次刷新约 `4.9 ms`、`300 FPS` 满帧率运行），并扩展出「低洼社区」「下穿立交」「山谷高校」三大典型城市场景与动态避水势场流线。

| Qoder 分屏联调 360 智能体与双势场 | 场景 02 · 下穿立交深槽积水与势场可视化 |
| :---: | :---: |
| ![阶段 2 Qoder 联调](docs/images/04-qoder-phase2-evacuation.png) | ![阶段 2 下穿立交势场](docs/images/05-phase2-underpass-flowfield.png) |

### 阶段 3 · 三维工程施工画笔、A/B 对照复演与算力跑分验证

接入桌面及触控射线拾取施工，支持手绘防洪沙袋墙、部署强排泵站与临时高地避难所；打通同参数 96 秒对照复演实测（专家方案使重点区水深降幅 `19%`，最大危险覆盖率由 `0.60%` 降至 `0.19%`），并集成 120 步 `WebGPU ≈ 2.2× CPU` 算力基准与离线 HTML 报告导出。

![阶段 3 工程施工画笔与 A/B 复演](docs/images/06-qoder-phase3-defense-ab.png)

### 阶段 4 · 日间写实沙盘、晶体透明 Liquid Glass、数值检验与物理寻优发布

在终版跃迁阶段，依托 Qoder 与前端视觉工作流将早期暗色 HUD 升级为日间写实地质剖面微缩沙盘与 **高通透 Liquid Glass** UI，完整融合 **AI 指挥官**、`120 s` 多 Worker 全物理帕累托寻优（实时推演实证例如山谷高校场景中自动生成的「咽喉截流」较传统横向消能坝减少重点区蓄水壅高，重点蓄水削减达 `49%`）、半隐式 Manning 底床摩阻、Defra `HR` 危险度与 CLI/端内一体的 **三大水动力学数值验证基准**，并通过 `sites:sites-hosting` 完成公网部署（真机实测 `WebGPU 274 FPS`，详细离线验证与三场景实测记录见 [`docs/validation-results.json`](docs/validation-results.json)）。

![终版日间写实沙盘与 Qoder 发布](docs/images/07-qoder-final-liquid-glass-publish.png)

---

## 端侧 INT8 物理神经代理加速（FloodResUNet-Tiny）

为兼顾 AI 寻优覆盖广度与实时施工交互体验，我们在 `CpuSweSolver` 离线并发采样生成 `3,600` 次 `120 s` 暴雨与反事实沙袋墙/泵站数据后，于 PyTorch 训练了轻量残差网络 `FloodResUNet-Tiny`，并导出 **`3.90×` 压缩的静态 INT8 ONNX 模型（`2.285 MB`）** 嵌入前端 `onnxruntime-web`：

* **360 组零泄漏测试集精度**：全域水深 `MAE = 1.18 cm`（FP32 为 `0.33 cm`）、$R^2 = 0.9827$、六级洪涝风险 `mAP = 0.9897`、峰值均值 `F1 = 0.964`；
* **端侧实测表现**：前端「一键布防 / 寻优方案」先由 INT8 模型扫描 **24 组参数化防线** 筛出 Top-2 强方案再交由 Web Worker 浅水引擎精算，直接斩获帕累托最优前两名；「技术抽屉」支持一键现场对比 FP32 vs INT8 端侧耗时（更多细节与完整训练/量化代码见 [`ml/flood_surrogate/README.md`](ml/flood_surrogate/README.md)）。

| Static INT8 六级风险 PR & F1 曲线 | 三场景含沙袋墙空间预测与误差对比 |
| :---: | :---: |
| ![Static INT8 PR 与 F1 曲线](ml/flood_surrogate/plots/01_pr_f1_curves_int8.png) | ![三场景空间淹没场对比](ml/flood_surrogate/plots/04_spatial_flood_comparison.png) |

---

## 项目目录结构

```text
├── index.html                        # 站点入口页面与标题元数据
├── vite.config.ts                    # Vite 8 构建、分包与本地 /functions/v1/app 代理配置
├── package.json                      # 依赖与构建 / 验证 / 云函数脚本
├── PRODUCT.md                        # 产品定位、交互指南与 Qoder 研发纪实
├── docs/
│   ├── validation-results.json       # 三大数值基准与三场景 120s 帕累托寻优离线实测汇总
│   └── images/                       # Qoder 4 阶段研发演进过程截图（01–07）
├── functions/
│   ├── index.ts                      # Qoder Sites Deno 云函数部署入口
│   └── handler.ts                    # /functions/v1/app AI 指挥官双模网关（大模型 + 物理代理兜底 + SSRF 防护）
├── dev/
│   └── function-local.ts             # 本地 Deno 函数调试入口（127.0.0.1:8000）
├── scripts/
│   ├── build.mjs                     # 生产构建入口
│   ├── check-node.mjs                # Node.js 版本校验
│   ├── sync-ort-wasm.mjs             # 同步 onnxruntime-web WASM 运行时资产至 public/ort/
│   ├── generate-dataset.mjs          # 24 线程 SWE 神经代理训练数据集采样入口
│   ├── validate.mjs                  # Rolldown 打包并执行数值基准验证的 CLI 入口
│   └── validation/main.ts            # 静水/质量/Stoker 溃坝验证与三场景 120s 全物理寻优批跑
├── ml/flood_surrogate/               # PyTorch 训练、D4 物理等变增强与静态 INT8 ONNX 量化套件
├── public/models/                    # 浏览器端 FloodResUNet FP32 / Static INT8 (.onnx) 与指标清单
└── src/
    ├── App.tsx                       # 主指挥台、五幕自动演练编排与跨面板状态联动
    ├── globals.css                   # 高通透 Liquid Glass 样式与深色热力模式对比度自适应
    ├── hooks/
    │   ├── useFloodSimulation.ts     # WebGPU / CPU 热切换、工程布防与同参数 A/B 复演调度
    │   └── usePlanOptimizer.ts       # Web Worker 寻优生命周期管理、参数缓存与并发取消控制
    ├── components/
    │   ├── Scene3D.tsx               # Three.js 三维沙盘、智能 X-Ray 遮挡透视、无人机与断面切片
    │   ├── sceneGeometry.ts          # 写实建筑贴图、四层地质剖面底座、跨渠桥梁与泵车模型
    │   ├── waterShader.ts            # Beer-Lambert 光学水体与等深线着色器
    │   ├── ControlHUD.tsx            # 左侧推演控制（水文 / 布防 / 引擎）
    │   ├── TelemetryHUD.tsx          # 右侧核心监测与实时趋势曲线
    │   ├── AiCommanderModal.tsx      # AI 指挥官（帕累托实测前沿 / 病灶 / 对话）
    │   ├── HydraulicProfileBar.tsx   # 实时水力纵断面激光仪与 Z 轴切片滑块
    │   ├── TechDrawer.tsx            # 算法内核（矢量图层 / 120 步算力基准 / 在线数值验证 / 核心方程）
    │   ├── ComparisonCard.tsx        # 干预前后 A/B 减灾成效对比卡
    │   ├── GuideOverlay.tsx          # 5 步交互快速指引
    │   └── SpringNumber.tsx          # 弹簧平滑数字读数动效
    └── engine/
        ├── sweSolver.ts              # CPU 二维浅水方程求解器（含半隐式 Manning 摩阻与 HR 统计）
        ├── webgpuKernels.ts          # WebGPU WGSL Compute 并行求解内核
        ├── storm.ts                  # 芝加哥设计暴雨时变雨峰模型
        ├── evacuationField.ts        # Eikonal / Dijkstra 双势场势能构建
        ├── evacuationSolver.ts       # 360 智能体避水疏散动力学求解
        ├── evacuationWorker.ts       # Web Worker 异步势场计算线程
        ├── planOptimizer.ts          # 无头 120s 全物理方案评估、自适应病灶策略生成与帕累托排序
        ├── planOptimizerPool.ts      # 多 Worker 并行评估池（支持异常自动降级）
        ├── planOptimizerWorker.ts    # 单方案物理推演 Worker 入口
        ├── aiCommander.ts            # 空间病灶扫描、自然语言意图路由与云端补充推理
        ├── validation.ts             # C-property / 质量守恒 / Stoker 解析解 / GPU 一致性验证核
        ├── engineeringTools.ts       # 沙袋墙 / 泵站 / 避难所网格注入与推荐防线
        ├── scenarios.ts              # 三大防汛场景地形拓扑与分场景弱势人群映射
        ├── benchmark.ts              # 120 步 GPU / CPU 独立吞吐跑分基准
        ├── report.ts                 # 离线 HTML/PDF 防汛评估报告生成器
        ├── soundscape.ts             # WebAudio 实时降雨与雷暴声场合成
        └── types.ts                  # 全链路类型定义
```

---

## 本地运行与 Qoder Sites 部署

### 本地开发、数值验证与生产构建

需要 Node.js `^22.13.0 || >=24.0.0`：

```sh
npm ci
npm run dev       # 本地开发服务（默认 http://127.0.0.1:5173/）
npm run validate  # 运行静水/质量/Stoker解析解数值检验与三场景 120s 物理寻优，刷新 docs/validation-results.json
npm run build     # TypeScript 类型校验 + Vite 生产构建至 dist/
npm run preview   # 本地预览生产产物 dist/
```

可选云函数本地调试（需安装 Deno）：

```sh
npm run check:function
npm run dev:function
```

### 部署说明（Qoder Sites / 静态与边缘函数）

- **构建与部署布局**：前端为纯静态构建产物（`webDirectory: "dist"`，`spa: false`），AI 指挥网关与大模型代理位于 Deno 无服务器函数目录（`functionDirectory: "functions"`，入口文件为 [`functions/index.ts`](functions/index.ts)，线上映射路由为 `/functions/v1/app`）。
- **无密钥零配置与云端增强双模**：未设置服务端大模型密钥时，[`functions/handler.ts`](functions/handler.ts) 与前端推理引擎自动走内置物理感知代理兜底，所有水动力采样、帕累托寻优与自然语言调度均可开箱运行；自部署或托管时，亦可在站点环境变量中配置 `DASHSCOPE_API_KEY`（或 `OPENAI_API_KEY`、`LLM_MODEL`、`LLM_BASE_URL`），或由访客在前端「AI 指挥官 → 对话 → 模型配置」填入临时 API Key 启用云端大模型研判。

---

## 开源协议与致谢

本项目开源组件及样式衍生说明请参阅 [`PROVENANCE.md`](PROVENANCE.md)。感谢 **Qoder** 与 **Qoder Sites** 为从零构建、多后端调试到公网无服务器托管提供的全流程工具支持。
