<div align="center">
  <img src="./docs/images/hero-banner.svg" alt="ElectrochemMaster — Unified Electrochemical Analysis Workbench" width="100%" />

  <br />

  <p>
    <img src="https://img.shields.io/badge/Version-0.5.1-0ea5e9?style=flat-square" alt="Version 0.5.1" />
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20(x64)-2563eb?style=flat-square" alt="Platform Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Stack-Tauri%20v2%20%C2%B7%20Rust%20%C2%B7%20React%2019-0f766e?style=flat-square" alt="Stack" />
    <a href="./docs/GITT_DCR_AUDIT.md"><img src="https://img.shields.io/badge/Oracle%20Verified-%E2%89%A4%201e--14-059669?style=flat-square" alt="Math Oracle Verified" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT License" /></a>
  </p>

  <p>
    <strong>面向电池与电化学界面动力学研究的离线原生桌面科学工作台</strong><br />
    <sub>将分散于辰华 (CHI)、ZView、MATLAB DRTtools、新威 (Neware) / 蓝电 (LAND) / 生物逻辑 (BioLogic)、Excel 与 OriginPro 的数据处理链路收敛至同一套确定性计算底座</sub>
  </p>

  <p>
    <a href="#界面与功能预览">界面预览</a> ·
    <a href="#核心特性概览">核心特性</a> ·
    <a href="#数据流与模块架构">架构总览</a> ·
    <a href="#四大工作台功能详解">工作台详解</a> ·
    <a href="#核心算法与数学口径">数学口径</a> ·
    <a href="#环境要求与快速上手">快速上手</a> ·
    <a href="./docs/GITT_DCR_AUDIT.md">算法审计报告</a>
  </p>
</div>

| 仪器二进制与通用表格直读 | Rust + TS 双核确定性精算 | 出版级可编辑工程一键交付 |
| :--- | :--- | :--- |
| 原生直读辰华 `.bin`（`IMP` / `CP` / `ISTEP`）、新威 `.ndax`、蓝电 `.cex`、BioLogic `.mpt` 及标准化 `.csv` / `.txt` / `.tsv` / `.xlsx` 脉冲表，免除手工导出文本与跨表拼接。 | Rust `eismaster-core` 驱动 CNLS 等效电路拟合、Lin-KK 检验与免 MATLAB 原生 DRT；TypeScript 脉冲核覆盖 24 种材料体系与多几何口径，经双独立 Python Oracle（`reference_oracles.py` + `multi_chemistry_oracle.py`）机器精度校验（误差 $\le 10^{-14}$ ）。 | 内建隔离 Python 3.11 桥接环境，本机直出多图层可编辑 **OriginPro `.opju`**（含期刊版式、3D 瀑布图、2D 云图与拟合方程标注）及溯源 `.xlsx`。 |

<p align="center">
  <img src="./docs/images/eis-workbench.png" alt="ElectrochemMaster EIS & DRT Workbench" width="100%" />
</p>

---

## 界面与功能预览

### 1. 脉冲扩散动力学分析 (`GITT`)
支持新威 `.ndax`、蓝电 `.cex`（含 1–7 档分步电流量程溯源）、BioLogic `.mpt` 与标准化 `.csv` / `.txt` / `.tsv` / `.xlsx` 脉冲表直读，并内置 24 种材料体系预设与按文件自动匹配；支持单/双面平面等效厚度与球形颗粒（ $L = R_p / 3$ ）双几何口径、充放电双向分支拆分、疑似两相平台自动提示及无模型伴随极化指标（瞬态 $iR$ 压降、非欧姆扩散极化 $\eta_{\text{diff}}$ ），同时可交互勾选曲线显隐、独显（Solo）与选择性同步导出。

<p align="center">
  <img src="./docs/images/pulse-gitt-workbench.png" alt="ElectrochemMaster GITT Workbench" width="98%" />
</p>

### 2. 直流内阻时间–电压与演变对比 (`DCR / HPPC`)
自动识别单脉冲多时刻 DCIR（`1s` / `2s` / `5s` / `10s` / `18s` / `30s` / `pulse_end`，含纳秒级容差匹配与未知切换延迟最坏边界护栏）、充放双向 HPPC 配对与两电流终止电压差分协议，默认剔除首段开路静置以对齐多测试仪放电零点（可一键切换原始总时间或脉冲区局部放大），同步绘制多样品 $E\text{-}t$ 曲线与 DCR / HPPC 演变趋势。

<p align="center">
  <img src="./docs/images/dcr-workbench.png" alt="ElectrochemMaster DCR Workbench" width="98%" />
</p>

### 3. 恒流充放电分段自动拼接与微分容量 (`CHI CC`)
自动过滤同目录阻抗谱并按样品与充放电方向串联辰华分段 `CP` / `ISTEP` 记录，支持比容量归一化与 $\mathrm{d}Q/\mathrm{d}V$ 微分容量峰位分析。

<p align="center">
  <img src="./docs/images/cc-workbench.png" alt="ElectrochemMaster CHI CC Workbench" width="98%" />
</p>

### 4. 跨表征共电位动力学联合 (`Cross-Modal`)
自动关联会话内的原位/准原位 EIS 拟合阻抗（ $R_{\mathrm{s}}, R_{\mathrm{SEI}}, R_{\mathrm{ct}}$ ）、GITT 表观扩散系数 $D_{\text{app}}(E)$ 与恒流充放电（CC）电位曲线，在同一电位坐标轴下直观揭示界面电荷转移与体相扩散的协同演变。

<p align="center">
  <img src="./docs/images/cross-modal-workbench.png" alt="ElectrochemMaster Cross-Modal Kinetics Workbench" width="98%" />
</p>

---

## 核心特性概览

- **多仪器二进制与通用脉冲表直读**：直接解析辰华 CHI `.bin`（`IMP` / `CP` / `ISTEP`）、`.txt` / `.csv`、新威 Neware `.ndax`、蓝电 LAND `.cex`（含 1–7 档分步电流量程识别与孤立 `0x33` 毛刺记录过滤）、BioLogic EC-Lab `.mpt` 以及标准化 `.csv` / `.txt` / `.tsv` / `.xlsx` 脉冲数据；内置 6 套多化学体系合成示例数据（NCM811 扣电双向 GITT、LFP 两相平台 GITT、石墨负极双向 GITT、钠电硬碳负极 GITT、扣电多电位单脉冲 DCIR、整芯双向 HPPC）供一键验证。
- **确定性双核科学引擎与多体系物理适配**：
  - **Rust 高性能阻抗核 (`eismaster-core`)**：复数非线性最小二乘（CNLS）等效电路拟合、自动单/双弧稳定性判别、Schönleber 线性 Kramers–Kronig（Lin-KK）有效性检验、免 MATLAB 原生 Gaussian-RBF 弛豫时间分布（DRT）反演。
  - **TypeScript 多体系脉冲引擎 (`src/science` & `src/product`)**：覆盖 24 种内置材料预设（一次 $\text{CF}_x$ / $\text{MnO}_2$ 、锂电正负极、钠电正负极、固态复合物、锂硫、水系锌体系及自定义材料）并按文件自动匹配；支持单/双面平面等效厚度与球形颗粒（ $L = R_p / 3$ ）双几何口径、短脉冲自适应早期 $\sqrt{t}$ 回归窗、稀疏采样静置尾段自适应回退、两相平台疑似标注与无模型伴随极化指标、未知切换延迟最坏边界护栏，以及单脉冲多时刻 DCIR / 双向 HPPC / 两电流差分 DCR；核心算子经双独立 Python Oracle（`reference_oracles.py` + `multi_chemistry_oracle.py`）机器精度校验（相对误差 $\le 10^{-14}$ ，详见 [docs/GITT_DCR_AUDIT.md](./docs/GITT_DCR_AUDIT.md)）。
- **克制一致的工作台布局与选择性同步导出**：依据 [DESIGN.md](./DESIGN.md) 规范锁定浅层级容器与 90% 中性色视觉基线，支持深色仪器态 / 白底论文态双画布切换、多样品叠加对比、单曲线显隐切换、`Alt + 单击` / `双击` 独显（Solo）、反选，并可在导出 `.xlsx` 与 `.opju` 时自由选择「仅导出当前勾选曲线」或「导出全部已分析样品」。
- **开箱即用的跨机 OriginPro `.opju` 原生导出**：安装包内建硬件隔离的嵌入式 Python 3.11 桥接环境（不受目标电脑 Conda / ChemOffice 等环境变量干扰），在本机装有 OriginPro 2024+ 时可直接生成含完整数据表、分组图层、3D 瀑布图、2D 云图及拟合公式箭头标注的可编辑 `.opju` 工程，内置 `Classic Heavy`、`ACS Modern`、`Nature Clean` 三套期刊版式预设。
- **防损坏统一工程归档 (`.ecproject`)**：采用 DEFLATE 流式压缩与同目录临时文件分块原子写入，支持跨 EIS / GITT / DCR / CC / 跨表征全模块会话状态保存与意外截断工程自动恢复。

---

## 数据流与模块架构

```mermaid
flowchart LR
    subgraph Raw["原始仪器与通用脉冲数据直读"]
        A1["辰华 CHI<br/>.bin / .txt / .csv"]
        A2["新威 Neware<br/>.ndax"]
        A3["蓝电 LAND<br/>.cex"]
        A4["BioLogic / 通用表格<br/>.mpt / .csv / .txt / .tsv / .xlsx"]
    end

    subgraph Core["确定性科学计算底座"]
        B1["Rust eismaster-core<br/>CNLS 拟合 · Lin-KK · 原生 DRT · CC 拼接"]
        B2["TypeScript 多体系脉冲引擎<br/>WH GITT · DCIR / HPPC / 差分 DCR · 误差与漂移审计"]
    end

    subgraph UI["四大专业分析工作台"]
        C1["EIS & DRT 阻抗工作台"]
        C2["GITT & DCR / HPPC 脉冲工作台"]
        C3["CHI CC 充放电拼接"]
        C4["Cross-Modal 跨表征联合"]
    end

    subgraph Out["出版级可追溯交付"]
        D1["结构化多工作表 .xlsx / .csv"]
        D2["原生可编辑 OriginPro .opju"]
        D3["统一压缩工程 .ecproject"]
    end

    A1 --> B1
    A2 --> B2
    A3 --> B2
    A4 --> B2
    B1 --> C1 & C3
    B2 --> C2
    C1 & C2 & C3 --> C4
    C1 & C2 & C3 & C4 --> D1 & D2 & D3
```

---

## 四大工作台功能详解

| 工作台 | 支持输入格式 | 核心科学分析能力 | 导出产物 |
| :--- | :--- | :--- | :--- |
| **交流阻抗与弛豫谱 (`EIS & DRT`)** | CHI `.bin` (`IMP`)、`.txt`、三列 `.csv` | 严格 `1:1` 等像素比例 Nyquist 图（`ResizeObserver` 锁定）、Bode 图与残差图；常驻双分界点滑块与 `±1 点` 微调、飞点剔除；单弧 `R(QRWo)` / 双弧 `R(QR)(Q(RWo))` / `Auto` 自动稳定性判别拟合（含 95% 置信区间）；Lin-KK 稳健性检验；内置免 MATLAB 快速 DRT + 可选外部 MATLAB `DRTtools` 桥接 | 8 列汇总表 `rs_rct` + `raw_plot` + `fit_overlay` + `fit_report` + `drt_peaks` / `drt_curves` (`.xlsx`/`.csv`/`.txt`)；12 图全量 **Origin `.opju`**（竖/横 3D 阻抗瀑布图、Nyquist 拟合叠图、 $R_{\mathrm{ct}}$ 演变图、全谱及高/中/低频分段 DRT 线图与 2D 云图） |
| **脉冲动力学 (`GITT & DCR / HPPC`)** | Neware `.ndax`、LAND `.cex`（含 1–7 档分步量程）、BioLogic `.mpt`、标准化 `.csv` / `.txt` / `.tsv` / `.xlsx`、`.pulselab` 及 6 套内置示例 | **GITT**：24 种材料预设与按文件自动匹配；平面（单/双面涂布）与球形颗粒（ $L = R_p / 3$ ）双几何模型；双向充放电分支拆分、疑似两相平台与无模型伴随极化指标（瞬态 $iR$ 压降、扩散极化 $\eta_{\text{diff}}$ ）；严格带载 $t_0$ 锚定 WH 端点法与短脉冲自适应早期 $\sqrt{t}$ 回归；缺失理论比容量时自动按库仑中点电位对齐公共电压窗口。<br/>**DCR / HPPC**：通用单脉冲多时刻（`1s` / `2s` / `5s` / `10s` / `18s` / `30s` / `pulse_end`，含纳秒容差与未知切换延迟最坏边界护栏）、双向 HPPC 配对及两电流终止电压差分内阻；默认对齐放电零点的全程/脉冲放大 $E\text{-}t$ 叠图对比 | 分模块或全工程多表 `.xlsx`（含 `Common_Voltage_Range`、`Manifest` 溯源清单及全量质控代码）；出版级 **Origin `.opju`**（`G1GittTrace`、`G2GittDli`、`G3Pulse`、`G4Tau` 单样品及多样品同色箭头方程叠加图 `G4TauAll`、`D1DcrTrace`、`D1bDcrPulseZoom`、`D2DcrBar`、`D3DcrTrend`） |
| **恒流充放电拼接 (`CHI CC`)** | CHI `CP` / `ISTEP` `.bin` | 自动扫描文件夹内分段 `_CC_` 记录并过滤同目录 EIS 谱图；按样品标识与充放电方向时序串联为连续曲线；支持比容量归一化与微分容量 $\mathrm{d}Q/\mathrm{d}V$ 分析 | `cc_curve` 与 `cc_segments` 双工作表 (`.xlsx`) |
| **跨表征动力学联合 (`Cross-Modal`)** | 自动汇聚会话内 EIS / GITT / CC 结果 | 自动提取文件名电位并支持手动覆盖校对；共电位轴联合绘制界面阻抗（ $R_{\mathrm{s}}, R_{\mathrm{SEI}}, R_{\mathrm{ct}}$ ）、GITT 表观扩散系数 $D_{\text{app}}(E)$ 与恒流充放电电压曲线，过期重算状态实时提示 | 4-Sheet 跨表征联合工作簿 (`.xlsx`) |

---

## 核心算法与数学口径

### 1. 等效电路 CNLS 拟合与自动单/双弧判别
内置恒相位元件（CPE） $Z_Q(\omega) = \dfrac{1}{Q(j\omega)^n}$ 与有限长开路 Warburg 扩散元件 $Z_{W_o}(\omega) = R_W \dfrac{\coth\left[(j\omega T_W)^{P_W}\right]}{(j\omega T_W)^{P_W}}$ ，支持单弧 `R_s + (Q_1 || (R_ct + W_o))` 与双弧 `R_s + (Q_1 || R_sei) + (Q_2 || (R_ct + W_o))`。`Auto` 模式通过主参数相对误差门控与简约性准则自动否决含噪单弧谱上的病态伪双弧过拟合。

### 2. 原生弛豫时间分布 (Native DRT)
采用 Gaussian 径向基函数（RBF）离散化与一阶导数 Tikhonov 正则化，通过 Lawson–Hanson 非负二次规划求解连续非负分布函数 $\gamma(\ln\tau) \ge 0$ ：

$$
Z(\omega) = R_\infty + \int_{-\infty}^{+\infty} \frac{\gamma(\ln\tau)}{1 + j\omega\tau}\thinspace\mathrm{d}\ln\tau
$$

### 3. GITT Weppner–Huggins 表观扩散系数与伴随极化口径
支持两种特征扩散长度 $L$ 几何模式，分别对应平面电极与球形颗粒扩散模型：

- **平面单/双面等效致密厚度**（单面 $N_{\text{sides}} = 1$ ，双面涂布 $N_{\text{sides}} = 2$ ）： $L = \dfrac{m}{N_{\text{sides}} \thinspace \rho A}$ （单面面积 $A = \pi (d/2)^2$ ）
- **球形颗粒特征扩散尺度**（球形颗粒半径 $R_p$ ）： $L = \dfrac{R_p}{3}$

在求得特征长度 $L$ 后，计算双向充放电端点与短时线性回归表观扩散系数，并同步输出无模型伴随极化指标（瞬态压降 $\Delta E_{iR} = V(t_0^+) - V_{\text{pre}}$ 与非欧姆扩散极化 $\eta_{\text{diff}} = \lvert \Delta E_t - \Delta E_s \rvert$ ）：

- **端点口径**

$$
D_{\text{ep}} = \frac{4}{\pi \tau} L^2 \left(\frac{\Delta E_s}{\Delta E_\tau}\right)^2
$$

- **短时 $\sqrt{t}$ 线性回归口径**

$$
D_{\text{reg}} = \frac{4}{\pi} \left(\frac{L \cdot \Delta E_s}{\tau \cdot \mathrm{d}E/\mathrm{d}\sqrt{t}}\right)^2
$$

### 4. 直流内阻 (`DCR / HPPC`)
- **单脉冲多时刻与 HPPC 阶跃内阻**： $R(t) = \dfrac{V(t) - V_{\text{base}}}{I(t) - I_{\text{base}}}$ （覆盖 `first_sample` / `1s` / `2s` / `5s` / `10s` / `18s` / `30s` / `pulse_end`；支持纳秒级容差匹配与未知切换延迟最坏双侧边界校验，充放电及 HPPC 回充脉冲恒输出正阻值）。
- **两电流终止电压差分内阻**： $R_{\text{diff}} = \dfrac{E_{I_1,\text{end}} - E_{I_2,\text{end}}}{I_{1,\text{med}} - I_{2,\text{med}}}$ （要求 $\lvert I_2 \rvert > \lvert I_1 \rvert$ ，支持混合电流量程分步精确分辨率核验）。

---

## 环境要求与快速上手

### 开发与构建依赖
- **操作系统**：Windows 10 / 11 (x64)，已安装 WebView2 Runtime（Windows 10/11 默认自带）
- **前端工具链**：Node.js `>= 20` 与 `npm`
- **桌面原生工具链**：Rust `>= 1.77.2`（`stable-x86_64-pc-windows-msvc`）及 Visual Studio C++ Build Tools
- **可选科学软件**：
  - **OriginPro 2024 或更高版本**：用于本机 COM 自动化直出 `.opju` 工程（无需手工安装 Python，构建脚本会自动准备隔离运行时）
  - **MATLAB**：仅在使用外部 MATLAB `DRTtools` 引擎时需要（内置 Rust Native DRT 无需安装 MATLAB）

### 常用命令

```powershell
# 1. 安装前端依赖
npm install

# 2. 运行完整类型检查、Vitest 单元/集成测试与前端生产构建
npm run check

# 3. 运行 Rust 核心算法与导出测试
cargo test --workspace

# 4. 启动 Tauri 桌面热重载开发窗口（首次运行会自动准备 origin_runtime）
npm run tauri:dev

# 5. 编译 Release 独立可执行文件与 NSIS 安装包（输出至 outputs/ 目录）
npm run tauri:build
```

> **构建缓存目录可选配置**：设置环境变量 `ECM_BUILD_DIR`（例如 `$env:ECM_BUILD_DIR = "D:\ecm-build"`）可将 Cargo 编译产物与嵌入式 Python 缓存重定向至指定磁盘目录。

---

## 仓库目录结构

```text
ElectrochemMaster/
├── DESIGN.md                 # 桌面工作台界面布局、色彩与渲染态验收基线规范
├── crates/
│   └── eismaster-core/       # Rust 科学计算核心：CHI 解析、CNLS 拟合、Lin-KK、原生 DRT、CC 拼接、Origin 调度
├── src/
│   ├── adapters/             # Neware (.ndax)、LAND (.cex)、BioLogic (.mpt) 与通用表格脉冲数据解析适配层
│   ├── science/              # 24 种材料预设、GITT / DCR / HPPC 物理公式、双几何误差传播、SOC 积分与 QC 契约
│   ├── product/              # 材料自动适配、实验配方门控、多体系示例数据集、短时回归拟合与曲线状态管理
│   ├── components/           # 出版级交互式 SVG 图表（Nyquist/Bode/DRT/BatchTrendPlot/TimelinePlot）
│   ├── workspaces/           # 四大核心工作台视图（Eis / Pulse / Cc / CrossModal）
│   └── app/                  # Web Worker 异步批处理、XLSX 生成、Origin 载荷组装与 .ecproject 归档
├── src-tauri/                # Tauri v2 桌面宿主命令桥接、原子分块写盘与打包配置
├── origin_bridge/            # OriginPro 2024+ Python COM 自动化绘图引擎、期刊样式预设与模板
├── matlab_bridge/            # 外部 MATLAB DRTtools 批处理桥接脚本
├── matlab-DRTtools-local/    # 内置 DRTtools 参考实现（MIT License）
├── tests/                    # 双独立 Python 第一性原理参考 Oracle、打包校验与性能压力测试
├── docs/                     # 算法数学审计报告与界面展示配图 (docs/images/)
└── scripts/                  # Tauri 构建、隔离 Python 运行时预置与 GUI 启动自检脚本
```

---

## 致谢与开源许可

- 仓库内 `matlab-DRTtools-local/` 目录集成自 Ciucci 课题组开源的 [DRTtools](https://github.com/ciuccislab/DRTtools)（Copyright (c) 2020 ciuccislab，遵循 MIT License）。
- 本项目基于 [MIT License](./LICENSE) 开源发布。
