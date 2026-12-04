<div align="center">
  <img src="./docs/images/hero-banner.svg" alt="ElectrochemMaster — Unified Electrochemical Analysis Workbench" width="100%" />

  <br />

  <p>
    <img src="https://img.shields.io/badge/Version-0.6.0-0ea5e9?style=flat-square" alt="Version 0.6.0" />
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20(x64)-2563eb?style=flat-square" alt="Platform Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Stack-Tauri%20v2%20%C2%B7%20Rust%20%C2%B7%20React%2019-0f766e?style=flat-square" alt="Stack" />
    <a href="./docs/GITT_DCR_AUDIT.md"><img src="https://img.shields.io/badge/Oracle%20Verified-%E2%89%A4%201e--14-059669?style=flat-square" alt="Math Oracle Verified" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT License" /></a>
  </p>

  <p>
    <strong>面向电池与电化学界面动力学研究的离线原生桌面科学工作台</strong><br />
    <sub>在同一套确定性计算底座内贯通辰华 (CHI)、新威 (Neware)、蓝电 (LAND)、BioLogic 与通用表格数据解析、五大动力学工作台建模及可编辑 OriginPro (.opju) 工程交付</sub>
  </p>

  <p>
    <a href="#五大专业分析工作台">五大工作台</a> ·
    <a href="#五大工作台能力矩阵">能力矩阵</a> ·
    <a href="#数据流与模块架构">架构总览</a> ·
    <a href="#核心算法与数学口径">数学口径</a> ·
    <a href="#支持仪器与归档格式">支持格式</a> ·
    <a href="#环境要求与验证流程">快速上手</a> ·
    <a href="#附录底层算法参考文献gbt-77142015">参考文献</a> ·
    <a href="./docs/GITT_DCR_AUDIT.md">算法审计报告</a>
  </p>
</div>

| 多仪器二进制与表格原生直读 | Rust + TypeScript 双核确定性引擎 | OriginPro `.opju` 跨模块原生导出 |
| :--- | :--- | :--- |
| 直接解析辰华 `.bin`（`IMP` / `CP` / `ISTEP`）、新威 `.ndax` / `.ndc`、蓝电 `.cex`、BioLogic `.mpt` 及标准化 `.txt` / `.csv` / `.tsv` / `.xlsx` 实验记录，免除手工文本转换与跨表拼接。 | Rust `eismaster-core` 执行 CNLS 等效电路与自定义 AST 拟合、传输线模型（TLM）、Schönleber Lin-KK 检验、原生 Gaussian-RBF L-DRT 反演与 CC 拼接；TypeScript `src/science` 覆盖 24 种材料预设 GITT / DCR / HPPC、长循环 SG ICA/DVA、多扫速 CV / Dunn / 变温 Randles–Ševčík、Bruce–Vincent $t_+$ 、平面 Wen-1979 PITT 及跨模态共电位 $D(E)$ 与 Arrhenius 分析，核心算子经独立 Python Oracle 校验（相对误差 $\le 10^{-14}$ ）。 | 内置隔离 Python 3.11 运行时与三路 COM 桥接引擎（`export_eis_origin.py`、`export_pulse_origin.py`、`export_kinetics_origin.py`），本机直出覆盖 EIS、脉冲、循环 / CV / $t_+$ / PITT 与跨表征模块的分组可编辑 **OriginPro `.opju`** 工程（含 `Classic Heavy`、`ACS Modern`、`Nature Clean` 三套期刊版式）及多工作表溯源 `.xlsx`。 |

<p align="center">
  <img src="./docs/images/eis-workbench.png" alt="ElectrochemMaster EIS & DRT Workbench" width="100%" />
</p>

---

## 五大专业分析工作台

### 1. 交流阻抗与弛豫时间分布 (`EIS & DRT`)
集成严格 `1:1` 等比例 Nyquist 图、Bode 图与相对残差图，提供基于 Levenberg–Marquardt 算法 [1] 与 Boukamp `EQUIVCRT` 框架 [2] 的 CNLS 复数非线性最小二乘拟合（内置单/双弧与 `Auto` 简约性判别，以及支持 `R / C / L / Q / W / Wo / Ws / Tlm / Tlms / Tlmf / Tlmsf` 11 类基元与 `@Id` 参数共享的 `custom:` 自定义串并联电路 AST 实时语法校验与 SVG 拓扑图预览）、De Levie 阻塞孔 [3] 与 Bisquert 多孔电极边界条件 [4, 5] 传输线模型（TLM）、Hsu–Mansfeld [6] / Brug [7] / Hirschorn 分布 [8] 等效电容 $C_{\text{eff}}$ 、复数电容谱 $C^*(\omega)$ [9]、低频 Warburg 扩散系数 $D_W$ [10]、变温电导率 $\sigma(T)$ 与 Arrhenius 活化能 $E_a$ 、免 MATLAB 原生 Gaussian-RBF 电感耦合 L-DRT 反演 [11]（含 GCV 广义交叉验证 [12] 与 L-curve 曲率准则 [13] 自动正则化寻优），以及兼容阻塞尾段的 Boukamp [14] / Schönleber [15] 线性 Kramers–Kronig（Lin-KK）有效性检验。

### 2. 脉冲扩散与内阻动力学 (`GITT & DCR / HPPC`)
内置 24 种电池材料体系预设与按文件自动适配。**GITT 模块**同时支持单/双面平面致密厚度与球形活性颗粒（ $L = R_p / 3$ ）双几何口径 Weppner–Huggins 求解 [16] 与有限脉冲/弛豫边界审计 [17]、充放电双向分支拆分、疑似两相平台标注、瞬态欧姆压降 $\Delta E_{iR}$ / 非欧姆扩散极化 $\eta_{\text{diff}}$ 提取及 Theil–Sen 非参数稳健静置漂移回归 [18]。**DCR / HPPC 模块**支持单脉冲多时刻 DCIR（`first_sample` / `1s` / `2s` / `5s` / `10s` / `18s` / `30s` / `pulse_end`，纳秒整数时间容差匹配与未知切换延迟双侧边界护栏）、双向 HPPC 配对与两电流终止电压差分 DCR，并提供曲线显隐切换、独显（Solo）与选择性同步导出。

<p align="center">
  <img src="./docs/images/pulse-gitt-workbench.png" alt="ElectrochemMaster GITT Workbench" width="49%" />
  <img src="./docs/images/dcr-workbench.png" alt="ElectrochemMaster DCR Workbench" width="49%" />
</p>

### 3. 循环与伏安动力学 (`Kinetics`：`循环与倍率` · `多扫速 CV` · `迁移数 t+` · `平面 PITT`)
在同一工作台内集成四类核心电极与电解质动力学方法：
- **长循环与倍率性能 + 增量容量/差分电压 (`ICA / DVA`)**：自动识别单步清零、单圈清零、跨圈累计容量差分与电流积分四类测试仪记录范式，计算库仑效率（CE）、分支独立积分能量效率（EE）、容量保持率与低倍率恢复率，并在等间距网格上通过二阶 Savitzky–Golay 解析导数 [19] 提取 $\mathrm{d}Q/\mathrm{d}V$ （ICA [20]）与 $\mathrm{d}V/\mathrm{d}Q$ （DVA [21]）特征峰。
- **多扫速循环伏安 (`Multi-Scan CV`)**：支持零电流与切线外推峰电流基线扣除、幂律关系 $i_p = a v^b$ [22] 双对数回归（含小样本精确 Student $t$ 分布 95% 置信区间）、Trasatti–Dunn 电容/扩散电流分离 $i(E, v) = k_1(E)v + k_2(E)v^{1/2}$ [23]（同步给出非负包络约束与未截断线性回归），以及任意温度 $T$ 下的 Randles [24]–Ševčík [25] 扩散系数 $D_{\text{CV}}$ 。
- **Bruce–Vincent 阳离子迁移数 (`t+`)**：联立小偏压恒电位极化电流瞬态（初始电流 $I_0$ 短时对数回归外推与稳态窗口 $I_{ss}$ 漂移审计）与配对极化前后 EIS 界面阻抗 $R_0, R_{ss}$ ，按 Evans–Vincent–Bruce 方程 [26] 求解未截断迁移数 $t_+$ 。
- **平面有限厚薄膜电位阶跃 (`Planar Wen-1979 PITT`)**：基于平面有限空间扩散理论 [27] 自动跳过阶跃初期双电层 RC 尖峰与欧姆受限区，提取短时 Cottrell 平台 $I\sqrt{t}$ （反演 $D_{\text{short}}$ ）与长时第一本征模单指数衰减 $\ln\vert I\vert$ – $t$ （反演 $D_{\text{long}}$ ），内置无量纲扩散时间 $\theta = D t / L^2$ 耗尽区门禁与未完全弛豫电量审计。

<p align="center">
  <img src="./docs/images/kinetics-workbench.png" alt="ElectrochemMaster Kinetics Workbench" width="98%" />
</p>

### 4. 恒流充放电分段拼接 (`CHI CC`)
自动过滤同目录阻抗谱并按样品标识与充放电方向串联辰华多段 `CP` / `ISTEP` 二进制记录，消除开路静置与电压回弹伪影，输出连续比容量曲线与微分容量 $\mathrm{d}Q/\mathrm{d}V$ 图谱。

<p align="center">
  <img src="./docs/images/cc-workbench.png" alt="ElectrochemMaster CHI CC Workbench" width="98%" />
</p>

### 5. 跨表征共电位动力学联合 (`Cross-Modal`)
在统一电位坐标轴下关联原位/准原位 EIS 界面阻抗（ $R_{\mathrm{s}}, R_{\mathrm{SEI}}, R_{\mathrm{ct}}$ ）、恒流充放电电压曲线及多方法表观扩散系数 $D(E)$ （汇集 GITT $D_{\text{ep}}/D_{\text{reg}}$ 、平面 PITT $D_{\text{short}}/D_{\text{long}}$ 正反扫迟滞分支、同样品组 EIS 低频 Warburg $D_W$ 与 CV 峰电位 $D_{\text{CV}}$ ，支持交互式序列显隐切换、自适应坐标重缩放与同心非遮挡标记），同时提供多温度阻抗谱体相离子电导率 Arrhenius 活化能联合分析。

<p align="center">
  <img src="./docs/images/cross-modal-workbench.png" alt="ElectrochemMaster Cross-Modal Kinetics Workbench" width="98%" />
</p>

---

## 五大工作台能力矩阵

| 工作台 | 支持输入格式 | 核心科学分析能力 | 导出产物（`.xlsx` / `.csv` / `.opju`） |
| :--- | :--- | :--- | :--- |
| **交流阻抗与弛豫谱 (`EIS & DRT`)** | CHI `.bin` (`IMP`)、BioLogic `.mpt` (`PEIS` / `GEIS`)、带表头或三列 `.txt` / `.csv` / `.tsv`（自动识别 `-Z''` 符号与 `mΩ`–`GΩ` / `kHz`–`MHz` 单位） | `1:1` Nyquist / Bode / 残差图；单/双弧、`Auto`、De Levie / Bisquert TLM 与 `custom:` 11 基元串并联 AST 拟合（含比例步长中心差分置信区间）；低频 Warburg $D_W$ 、Hsu–Mansfeld / Brug $C_{\text{eff}}$ 、复数电容 $C^*(\omega)$ 、电导率 $\sigma(T)$ ；阻塞感知 Schönleber Lin-KK；原生 Gaussian-RBF L-DRT（GCV / L-curve）与外部 MATLAB `DRTtools` 桥接 | `rs_rct`、`raw_plot`、`fit_overlay`、`fit_report`、`drt_peaks` / `drt_curves` 及衍生分析表 (`.xlsx`/`.csv`/`.txt`)；12 图全量 **Origin `.opju`**（竖/横 3D 瀑布图、Nyquist 叠图、 $R_{\mathrm{ct}}$ 演变图、全谱及分段 DRT 线图与等距重采样 2D 云图） |
| **脉冲动力学 (`GITT & DCR / HPPC`)** | Neware `.ndax` / 配对 `.ndc`、LAND `.cex`（1–7 档分步量程与截断尾段审计）、BioLogic `.mpt`、标准化 `.csv` / `.txt` / `.tsv` / `.xlsx`、`.pulselab` 及 6 套内置示例 | **GITT**：24 种材料预设；平面（单/双面）与球形（ $L = R_p / 3$ ）双几何；双向分支拆分、疑似两相平台与伴随极化（ $\Delta E_{iR}, \eta_{\text{diff}}$ ）；带载 $t_0$ 锚定端点法与自适应早期 $\sqrt{t}$ 回归。<br/>**DCR / HPPC**：单脉冲多时刻 DCIR、双向 HPPC 配对与两电流差分内阻；零点对齐全程与脉冲放大 $E$ – $t$ 叠图 | 分模块或全工程多表 `.xlsx`（含 `Common_Voltage_Range`、`Manifest` 哈希溯源与质控代码）；出版级 **Origin `.opju`**（`G1GittTrace`、`G2GittDli`、`G3Pulse`、`G4Tau`、`G4TauAll`、`D1DcrTrace`、`D1bDcrPulseZoom`、`D2DcrBar`、`D3DcrTrend`） |
| **循环与伏安动力学 (`Kinetics`)** | Neware `.ndax`、LAND `.cex`、BioLogic `.mpt`、CHI / 通用 `.txt` / `.csv` / `.tsv` / `.xlsx` 及 4 套内置动力学示例 | **循环与倍率**：CE / EE、保持率、倍率恢复率、多圈 $V(Q)$ 与等距网格 SG 二阶解析导数 ICA（ $\mathrm{d}Q/\mathrm{d}V$ ）/ DVA（ $\mathrm{d}V/\mathrm{d}Q$ ）。<br/>**多扫速 CV**：基线扣峰、幂律 $b$ 值、Dunn $k_1 v + k_2 v^{1/2}$ 包络与代数分离、变温 Randles–Ševčík $D_{\text{CV}}$ 。<br/>**阳离子迁移数 (`t+`)**：Evans–Vincent–Bruce 极化瞬态 + 配对 EIS $R_0, R_{ss}$ 。<br/>**平面 PITT**：Wen-1979 短时 Cottrell $D_{\text{short}}$ 与长时本征模 $D_{\text{long}}$ 及 $\theta$ 耗尽门禁 | 单子模块或四合一全套 `.xlsx`；按 Project Explorer 子目录组织的 **Origin `.opju`**（`/Cycling_ICA`：`G1CycRet`、`G2CycVq`、`G3CycIca`；`/CV_Dunn`：`G1CvLoop`、`G2CvBval`、`G3CvDunn`、`G4CvRs`；`/Transference_BV`：`G1BvIt`、`G2BvNyq`；`/PITT_Diffusion`：`G1PittDiff`、`G2PittCot`、`G3PittEig`） |
| **恒流充放电拼接 (`CHI CC`)** | CHI `CP` / `ISTEP` `.bin` | 自动过滤同目录 EIS 谱图并防样品前缀碰撞；按样品与充放电方向串联分段记录；支持比容量归一化与防回弹微分容量 $\mathrm{d}Q/\mathrm{d}V$ | `cc_curve` 与 `cc_segments` 双工作表 (`.xlsx` / `.csv`) |
| **跨表征动力学联合 (`Cross-Modal`)** | 会话内 EIS / GITT / PITT / CV / CC 实时汇聚 | 共电位界面阻抗 $R_{\mathrm{s}}, R_{\mathrm{SEI}}, R_{\mathrm{ct}}(E)$ 与 CC 曲线对齐；多方法 $D(E)$ 联合对比（含双向 PITT 正反扫分支拆分与跨样品离散点保护）；变温离子电导率 $\sigma(T)$ / $\sigma T$ Arrhenius 活化能拟合 | 跨表征联合工作簿 (`.xlsx`)；**Origin `.opju`** `/CrossModal_Joint`（`CmCondArrh` + `G1CmArrh`、`CmMultiDiff` + `G2CmDiff`） |

---

## 数据流与模块架构

仓库遵循严格单向无环分层架构（由 `tests/architecture/architecture.guard.test.ts` 通过 TypeScript AST 与 Tarjan 强连通分量检测强制守卫，详见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)）：

```mermaid
flowchart LR
    subgraph Raw["多源仪器二进制与通用表解析 (src/adapters + eismaster-core)"]
        A1["辰华 CHI (.bin / .txt / .csv)"]
        A2["新威 Neware (.ndax / .ndc)"]
        A3["蓝电 LAND (.cex)"]
        A4["BioLogic (.mpt) 与通用表格 (.csv / .tsv / .txt / .xlsx)"]
    end

    subgraph Core["双核确定性科学引擎"]
        B1["Rust eismaster-core (CNLS / AST / TLM / Lin-KK / L-DRT / CC)"]
        B2["TypeScript src/science (GITT / DCR / Cycling ICA-DVA / CV-Dunn / BV t+ / PITT / EIS Derived)"]
    end

    subgraph Workbenches["五大专业分析工作台 (src/workspaces)"]
        C1["1. EIS & DRT 交流阻抗"]
        C2["2. GITT & DCR / HPPC 脉冲动力学"]
        C3["3. Kinetics 循环 · CV · t+ · PITT"]
        C4["4. CHI CC 恒流充放电拼接"]
        C5["5. Cross-Modal 跨表征联合"]
    end

    subgraph Delivery["可编辑工程与溯源交付"]
        D1["多工作表溯源工作簿 (.xlsx / .csv)"]
        D2["嵌入式 Python 3.11 -> OriginPro (.opju)"]
        D3["统一流式原子归档 (.ecproject / .pulselab)"]
    end

    A1 --> B1 & B2
    A2 --> B2
    A3 --> B2
    A4 --> B1 & B2
    B1 --> C1 & C4
    B2 --> C1 & C2 & C3
    C1 & C2 & C3 & C4 --> C5
    C1 & C2 & C3 & C4 & C5 --> D1 & D2 & D3
```

---

## 核心算法与数学口径

### 1. 等效电路 CNLS、传输线模型 (TLM) 与阻抗衍生指标

**基础与扩散元件**（采用 Levenberg–Marquardt 阻尼最小二乘 [1] 与 Boukamp 复数非线性最小二乘框架 [2] 求解）：恒相位元件 $Z_Q(\omega)$ 、有限长开路（阻塞）Warburg $Z_{W_o}(\omega)$ （无源扩散指数上界 $P_W \le 0.5$ ）与有限长短路（透射）Warburg $Z_{W_s}(\omega)$ 定义为：

$$
Z_Q(\omega) = \frac{1}{Q(j\omega)^n}, \qquad Z_{W_o}(\omega) = R_W \frac{\coth\left[(j\omega T_W)^{P_W}\right]}{(j\omega T_W)^{P_W}}, \qquad Z_{W_s}(\omega) = R_W \frac{\tanh\left[(j\omega T_W)^{P_W}\right]}{(j\omega T_W)^{P_W}}
$$

**De Levie / Bisquert 多孔电极传输线模型** [3–5]：支持孔道离子电阻 $R_{\text{ion}}$ 与孔壁界面阻抗 $\zeta(\omega)$ 耦合的开路端（`Tlm` / `Tlmf`）与短路端（`Tlms` / `Tlmsf`）闭式解：

$$
Z_{\text{TLM,open}}(\omega) = \sqrt{R_{\text{ion}}\,\zeta(\omega)}\,\coth\left(\sqrt{\frac{R_{\text{ion}}}{\zeta(\omega)}}\right), \qquad Z_{\text{TLM,short}}(\omega) = \sqrt{R_{\text{ion}}\,\zeta(\omega)}\,\tanh\left(\sqrt{\frac{R_{\text{ion}}}{\zeta(\omega)}}\right)
$$

**等效电容与复数电容谱**：同步支持并联表面时间常数分布（Hsu–Mansfeld [6]）与法向界面电阻耦合分布（Brug [7]；两类分布适用边界参见 Hirschorn 等 [8]）等效电容，以及复数电容频谱 [9]：

$$
C_{\text{HM}} = Q^{1/n} R_{\text{ct}}^{(1-n)/n}, \qquad C_{\text{Brug}} = Q^{1/n}\left(\frac{1}{R_s} + \frac{1}{R_{\text{ct}}}\right)^{(n-1)/n}, \qquad C^*(\omega) = \frac{1}{j\omega Z(\omega)} = C'(\omega) - jC''(\omega)
$$

**低频 Warburg 扩散系数** [10]：对低频 $Z'(\omega)$ 与 $-Z''(\omega)$ 关于 $\omega^{-1/2}$ 提取 Warburg 系数 $\sigma_W$ ，支持嵌入宿主热力学斜率与理想稀溶液双口径：

$$
D_W = \frac{1}{2}\left(\frac{\left| \mathrm{d}E/\mathrm{d}c \right|}{n F A \sigma_W}\right)^2 \quad \text{或} \quad D_W = \frac{1}{2}\left(\frac{R T}{n^2 F^2 A c\,\sigma_W}\right)^2
$$

### 2. 原生电感耦合弛豫时间分布 (L-DRT) 与 Schönleber Lin-KK

**Gaussian-RBF L-DRT** [11]：联立欧姆电阻 $R_\infty \ge 0$ 、串联电感 $L_0 \ge 0$ 与非负连续弛豫分布 $\gamma(\ln\tau) \ge 0$ ，通过一阶/二阶导数 Tikhonov 正则化与非负二次规划求解，并支持广义交叉验证（GCV [12]）与 L-curve 曲率最大化准则 [13] 自动选定正则化参数 $\lambda$ ：

$$
Z(\omega) = R_\infty + j\omega L_0 + \int_{-\infty}^{+\infty} \frac{\gamma(\ln\tau)}{1 + j\omega\tau}\,\mathrm{d}\ln\tau
$$

**阻塞感知 Schönleber Lin-KK** [14, 15]：在对数等距 Voigt 单元链基础上引入无量纲化串联电容项 $-j(\omega_{\min}/\omega)X_C$ 与串联电感项 $j(\omega/\omega_{\max})X_L$ ，以质量因子 $\mu$ 判据抑制过拟合，避免阻塞电极低频电容尾段被误判为违反因果性：

$$
\mu = 1 - \frac{\sum_{R_k < 0} \left| R_k \right|}{\sum_{R_k \ge 0} R_k} \le c
$$

### 3. Weppner–Huggins GITT 与脉冲内阻 (`DCR / HPPC`)

**特征扩散长度**（ $L$ ）：平面单/双面涂布取 $L = \frac{m}{N_{\text{sides}}\,\rho A}$ ；球形颗粒模型取 $L = \frac{R_p}{3}$ 。

**端点口径与短时回归口径** [16, 17]（静置基线残余漂移率同步经 Theil–Sen 稳健非参数斜率回归 [18] 审计）：

$$
D_{\text{ep}} = \frac{4}{\pi \tau} L^2 \left(\frac{\Delta E_s}{\Delta E_\tau}\right)^2, \qquad D_{\text{reg}} = \frac{4}{\pi} \left(\frac{L \cdot \Delta E_s}{\tau \cdot \mathrm{d}E/\mathrm{d}\sqrt{t}}\right)^2
$$

**多时刻 DCIR / HPPC 与两电流差分内阻**：

$$
R(t) = \frac{V(t) - V_{\text{base}}}{I(t) - I_{\text{base}}}, \qquad R_{\text{diff}} = \frac{E_{I_1,\text{end}} - E_{I_2,\text{end}}}{I_{1,\text{med}} - I_{2,\text{med}}} \quad \left(\left| I_2 \right| > \left| I_1 \right|\right)
$$

### 4. 循环微分分析 (`ICA / DVA`) 与多扫速循环伏安 (`CV`)

**等间距网格 Savitzky–Golay ICA / DVA** [19–21]：对单调有效分支重采样至均匀步长 $\Delta V$ （或 $\Delta Q$ ）网格，直接由二阶多项式卷积核解析导数求取 $\mathrm{d}Q/\mathrm{d}V$ 与 $\mathrm{d}V/\mathrm{d}Q$ ，抑制 ADC 电压量化台阶引起的差分噪声放大。

**伏安幂律指数与 Trasatti–Dunn 电容/扩散分离** [22, 23]：提取峰电流幂律指数 $b$ 与固定电位电流分离系数 $k_1(E), k_2(E)$ ：

$$
\left| i_p \right| = a v^b \Longleftrightarrow \ln\left| i_p \right| = \ln a + b \ln v, \qquad \frac{i(E, v)}{v^{1/2}} = k_1(E)\,v^{1/2} + k_2(E)
$$

**任意温度 Randles–Ševčík 方程** [24, 25]（在 $25\,{}^\circ\mathrm{C}$ 下自动退化为经典系数 $2.69 \times 10^5$ ）：

$$
\left| i_p \right| = 0.4463\,n F A c \sqrt{\frac{n F v D_{\text{CV}}}{R T}}
$$

### 5. Bruce–Vincent 阳离子迁移数 (`t+`) 与平面 Wen-1979 `PITT`

**Evans–Vincent–Bruce 界面阻抗校正迁移数** [26]（保留真实代数计算值，不强制截断至 $[0, 1]$ 区间以暴露负迁移数或界面钝化失真）：

$$
t_+ = \frac{I_{ss}\left(\Delta V - I_0 R_0\right)}{I_0\left(\Delta V - I_{ss} R_{ss}\right)}
$$

**平面有限厚薄膜单侧阻塞扩散** [27]：设短时 Cottrell 平台均值 $M = \overline{\vert I(t)\vert \sqrt{t}}$ （无量纲时间守卫 $\theta_{\max,\text{short}} = D_{\text{short}} t_{\max} / L^2 \le 0.20$ ）及长时第一本征模（ $\theta_{\min,\text{long}} \ge 0.12$ ）对数衰减斜率 $B = -\frac{\mathrm{d}\ln\vert I(t)\vert}{\mathrm{d}t}$ ：

$$
D_{\text{short}} = \pi \left(\frac{M \cdot L}{\Delta Q}\right)^2, \qquad D_{\text{long}} = \frac{4 L^2 B}{\pi^2}
$$

### 6. 体相离子电导率与 Arrhenius 活化能

由样品厚度 $l$ 、电极面积 $A$ 与体相电阻 $R_b$ 计算电导率 $\sigma = \frac{l}{R_b A}$ ，同步支持聚合物/液态电解质惯例与晶态固态电解质 Nernst–Einstein 惯例：

$$
\ln\sigma = \ln\sigma_0 - \frac{E_a}{R T}, \qquad \ln(\sigma T) = \ln A_0 - \frac{E_a}{R T}
$$

---

## 支持仪器与归档格式

| 类别 | 扩展名 | 解析与持久化说明 |
| :--- | :--- | :--- |
| **辰华 CHI 仪器数据** | `.bin`、`.txt`、`.csv` | 原生解析二进制 `IMP`（交流阻抗）与多段 `CP` / `ISTEP`（恒流充放电拼接）及文本谱图 |
| **新威 Neware 测试数据** | `.ndax`、`.ndc` | 解析 ZIP 容器内二进制流及配对 `data.ndc` / `data_step.ndc` / `data_runInfo.ndc` 脉冲与循环记录 |
| **蓝电 LAND 测试数据** | `.cex` | 二进制直读，含 1–7 档分步电流量程分辨率核验、孤立 `0x33` 毛刺过滤与截断尾段告警 |
| **BioLogic EC-Lab 数据** | `.mpt` | 支持 `PEIS` / `GEIS` 阻抗谱（含欧陆逗号小数点与 `mΩ`–`GΩ` 前缀）、GITT / DCR、CV 与恒电位阶跃 |
| **通用标准表格** | `.csv`、`.tsv`、`.txt`、`.xlsx` | 支持带单位表头或标准列序的 EIS 谱、脉冲表、长循环充放电、多扫速 CV、极化瞬态 CA 与多阶跃 PITT |
| **统一工程归档** | `.ecproject`、`.pulselab`、`.gittdcr`、`.ecmaster`、`.json` | `.ecproject` 采用流式 DEFLATE 与同目录 `.ecmtmp` 原子替换（`workbench-state.json` 固定于 ZIP 偏移 `0`，内嵌 `pulse-archive.pulselab` 与 `kinetics-state.json`），跨五大工作台完整保存会话状态 |

---

## 环境要求与验证流程

### 开发与运行环境
- **操作系统**：Windows 10 / 11 (x64)，带 WebView2 Runtime（Windows 10/11 默认内置）
- **前端工具链**：Node.js `>= 20` 与 `npm`
- **原生桌面工具链**：Rust `>= 1.77.2`（`stable-x86_64-pc-windows-msvc`）及 Visual Studio C++ Build Tools
- **可选外部科学软件**：
  - **OriginPro 2024+**：用于本机 COM 自动化直出 `.opju` 工程（安装包内建隔离 Python 3.11 运行时，无需在系统安装 Python）
  - **MATLAB**：仅在调用外部 MATLAB `DRTtools` 引擎时需要（内置 Rust Native L-DRT 无需安装 MATLAB）

### 构建与全量回归验证命令

```powershell
# 1. 安装前端依赖
npm ci

# 2. 前端类型检查、Vitest 单元/架构守卫测试与生产包构建
npm run check

# 3. Rust 科学计算核与 Tauri 命令测试
cargo test --workspace

# 4. Python Origin 桥接语法编译检查与双独立 Oracle 校验
.\origin_runtime\python.exe -m py_compile origin_bridge\origin_styles.py origin_bridge\export_eis_origin.py origin_bridge\export_pulse_origin.py origin_bridge\export_kinetics_origin.py origin_bridge\pulse_data.py origin_bridge\pulse_gitt.py origin_bridge\pulse_dcr.py origin_bridge\kinetics_cycling.py origin_bridge\kinetics_cv.py origin_bridge\kinetics_transient.py origin_bridge\kinetics_cross_modal.py
.\origin_runtime\python.exe -m unittest discover -s tests\oracles -p "test_*.py" -v

# 5. 启动 Tauri 桌面热重载窗口
npm run tauri:dev

# 6. 编译 Release 独立可执行文件与 Windows NSIS 安装包（产物同步至 outputs/）
npm run tauri:build
```

> **构建缓存目录配置**：可通过 `$env:ECM_BUILD_DIR = "D:\ecm-build"` 将 Cargo 编译产物与隔离 Python 预置缓存定向至指定磁盘路径。

---

## 仓库目录结构

```text
ElectrochemMaster/
├── AGENTS.md                 # 分层依赖边界、兼容性契约与自动化验证指南
├── DESIGN.md                 # 桌面工作台布局、4px 栅格与深浅双主题视觉规范
├── crates/
│   └── eismaster-core/       # Rust 科学计算核：CHI/MPT 解析、CNLS/AST/TLM 拟合、Lin-KK、L-DRT、CC 拼接、Origin 调度
├── src/
│   ├── science/              # 纯物理数学层：精确整数时间、24 种材料预设、GITT/DCR、EIS 衍生、循环 ICA/DVA、CV/Dunn、t+、PITT
│   ├── adapters/             # 纯仪器解析层：Neware (.ndax/.ndc)、LAND (.cex)、BioLogic (.mpt)、表格及循环/CV/CA/PITT 解析器
│   ├── platform/             # 运行时抽象单点：Tauri IPC、原生文件对话框、原子导出、localStorage、文件分类与流式 XLSX
│   ├── eis/                  # EIS/CC/Arrhenius 领域模型、自定义电路拓扑预览、.ecproject 统一归档与命令桥接
│   ├── product/              # GITT/DCR 领域协议、最小实验配方门控与曲线显隐状态投影
│   ├── app/                  # 应用编排：批处理流水线、Web Worker 客户端、多化学体系示例与 XLSX/Origin 导出组装
│   ├── workers/              # 独立 Web Workers（标准化解析、脉冲分析、大循环与项目归档）
│   ├── components/           # 交互式科学图表组件（EIS、GITT/DCR、循环/CV/t+/PITT、跨模态）
│   ├── workspaces/           # 五大专业工作台（Eis / Pulse / Kinetics / Cc / CrossModal）
│   └── shell/                # 根会话管理（useWorkbenchSession）、左侧主导航栏与全局拖拽路由
├── src-tauri/                # Tauri v2 桌面宿主命令层（resources / io / classify / eis / drt / cc / origin）
├── origin_bridge/            # OriginPro 2024+ Python COM 绘图引擎（EIS / Pulse / Kinetics / Cross-Modal）与期刊样式预设
├── matlab_bridge/            # 外部 MATLAB DRTtools 批处理桥接脚本
├── matlab-DRTtools-local/    # 内置 DRTtools 参考实现（MIT License）
├── tests/                    # 架构边界守卫、Python 第一性原理参考 Oracles 与 Windows 打包校验测试
├── docs/                     # 架构地图 (ARCHITECTURE.md)、算法审计报告与工作台界面配图
└── scripts/                  # Tauri 构建、隔离 Python 运行时预置与 GUI 启动自检脚本
```

---

## 附录：底层算法参考文献（GB/T 7714—2015）

[1] MARQUARDT D W. An algorithm for least-squares estimation of nonlinear parameters[J]. Journal of the Society for Industrial and Applied Mathematics, 1963, 11(2): 431-441. DOI:10.1137/0111030.

[2] BOUKAMP B A. A nonlinear least squares fit procedure for analysis of immittance data of electrochemical systems[J]. Solid State Ionics, 1986, 20(1): 31-44. DOI:10.1016/0167-2738(86)90031-7.

[3] DE LEVIE R. On porous electrodes in electrolyte solutions[J]. Electrochimica Acta, 1963, 8(10): 751-780. DOI:10.1016/0013-4686(63)80042-0.

[4] BISQUERT J, GARCIA-BELMONTE G, FABREGAT-SANTIAGO F, et al. Doubling exponent models for the analysis of porous film electrodes by impedance. Relaxation of TiO2 nanoporous in aqueous solution[J]. The Journal of Physical Chemistry B, 2000, 104(10): 2287-2298. DOI:10.1021/jp993148h.

[5] BISQUERT J. Influence of the boundaries in the impedance of porous film electrodes[J]. Physical Chemistry Chemical Physics, 2000, 2(18): 4185-4192. DOI:10.1039/b001708f.

[6] HSU C H, MANSFELD F. Technical note: Concerning the conversion of the constant phase element parameter Y0 into a capacitance[J]. Corrosion, 2001, 57(9): 747-748. DOI:10.5006/1.3280607.

[7] BRUG G J, VAN DEN EEDEN A L G, SLUYTERS-REHBACH M, et al. The analysis of electrode impedances complicated by the presence of a constant phase element[J]. Journal of Electroanalytical Chemistry and Interfacial Electrochemistry, 1984, 176(1-2): 275-295. DOI:10.1016/S0022-0728(84)80324-1.

[8] HIRSCHORN B, ORAZEM M E, TRIBOLLET B, et al. Determination of effective capacitance and film thickness from constant-phase-element parameters[J]. Electrochimica Acta, 2010, 55(21): 6218-6227. DOI:10.1016/j.electacta.2009.10.065.

[9] TABERNA P L, SIMON P, FAUVARQUE J F. Electrochemical characteristics and impedance spectroscopy studies of carbon-carbon supercapacitors[J]. Journal of The Electrochemical Society, 2003, 150(3): A292-A300. DOI:10.1149/1.1543948.

[10] HO C, RAISTRICK I D, HUGGINS R A. Application of A-C techniques to the study of lithium diffusion in tungsten trioxide thin films[J]. Journal of The Electrochemical Society, 1980, 127(2): 343-350. DOI:10.1149/1.2129668.

[11] WAN T H, SACCOCCIO M, CHEN C, et al. Influence of the discretization methods on the distribution of relaxation times deconvolution: Implementing radial basis functions with DRTtools[J]. Electrochimica Acta, 2015, 184: 483-499. DOI:10.1016/j.electacta.2015.09.097.

[12] CRAVEN P, WAHBA G. Smoothing noisy data with spline functions: Estimating the correct degree of smoothing by the method of generalized cross-validation[J]. Numerische Mathematik, 1978, 31(4): 377-403. DOI:10.1007/BF01404567.

[13] HANSEN P C. Analysis of discrete ill-posed problems by means of the L-curve[J]. SIAM Review, 1992, 34(4): 561-580. DOI:10.1137/1034115.

[14] BOUKAMP B A. A linear Kronig-Kramers transform test for immittance data validation[J]. Journal of The Electrochemical Society, 1995, 142(6): 1885-1894. DOI:10.1149/1.2044210.

[15] SCHÖNLEBER M, KLOTZ D, IVERS-TIFFÉE E. A method for improving the robustness of linear Kramers-Kronig validity tests[J]. Electrochimica Acta, 2014, 131: 20-27. DOI:10.1016/j.electacta.2014.01.034.

[16] WEPPNER W, HUGGINS R A. Determination of the kinetic parameters of mixed-conducting electrodes and application to the system Li3Sb[J]. Journal of The Electrochemical Society, 1977, 124(10): 1569-1578. DOI:10.1149/1.2133112.

[17] KANG S D, CHUEH W C. Galvanostatic intermittent titration technique reinvented: Part I. A critical review[J]. Journal of The Electrochemical Society, 2021, 168(12): 120504. DOI:10.1149/1945-7111/ac3940.

[18] SEN P K. Estimates of the regression coefficient based on Kendall's tau[J]. Journal of the American Statistical Association, 1968, 63(324): 1379-1389. DOI:10.1080/01621459.1968.10480934.

[19] SAVITZKY A, GOLAY M J E. Smoothing and differentiation of data by simplified least squares procedures[J]. Analytical Chemistry, 1964, 36(8): 1627-1639. DOI:10.1021/ac60214a047.

[20] DUBARRY M, SVOBODA V, HWU R, et al. Incremental capacity analysis and close-to-equilibrium OCV measurements to quantify capacity fade in commercial rechargeable lithium batteries[J]. Electrochemical and Solid-State Letters, 2006, 9(10): A454-A457. DOI:10.1149/1.2221767.

[21] BLOOM I, JANSEN A N, ABRAHAM D P, et al. Differential voltage analyses of high-power, lithium-ion cells: 1. Technique and application[J]. Journal of Power Sources, 2005, 139(1-2): 295-303. DOI:10.1016/j.jpowsour.2004.07.021.

[22] LINDSTRÖM H, SÖDERGREN S, SOLBRAND A, et al. Li+ ion insertion in TiO2 (anatase). 2. Voltammetry on nanoporous films[J]. The Journal of Physical Chemistry B, 1997, 101(39): 7717-7722. DOI:10.1021/jp970490q.

[23] WANG J, POLLEUX J, LIM J, et al. Pseudocapacitive contributions to electrochemical energy storage in TiO2 (anatase) nanoparticles[J]. The Journal of Physical Chemistry C, 2007, 111(40): 14925-14931. DOI:10.1021/jp074464w.

[24] RANDLES J E B. A cathode ray polarograph. Part II.—The current-voltage curves[J]. Transactions of the Faraday Society, 1948, 44: 327-338. DOI:10.1039/TF9484400327.

[25] ŠEVČÍK A. Oscillographic polarography with periodical triangular voltage[J]. Collection of Czechoslovak Chemical Communications, 1948, 13: 349-377. DOI:10.1135/cccc19480349.

[26] EVANS J, VINCENT C A, BRUCE P G. Electrochemical measurement of transference numbers in polymer electrolytes[J]. Polymer, 1987, 28(13): 2324-2328. DOI:10.1016/0032-3861(87)90394-6.

[27] WEN C J, BOUKAMP B A, HUGGINS R A, et al. Thermodynamic and mass transport properties of "LiAl"[J]. Journal of The Electrochemical Society, 1979, 126(12): 2258-2266. DOI:10.1149/1.2128939.

---

## 致谢与开源许可

- 仓库内 `matlab-DRTtools-local/` 目录集成自 Ciucci 课题组开源的 [DRTtools](https://github.com/ciuccislab/DRTtools)（Copyright (c) 2020 ciuccislab，遵循 MIT License）。
- 本项目基于 [MIT License](./LICENSE) 开源发布。
