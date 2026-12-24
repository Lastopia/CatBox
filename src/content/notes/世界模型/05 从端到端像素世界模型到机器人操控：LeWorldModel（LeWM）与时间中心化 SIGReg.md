---
order: 5
date: 2026-12-20
description: 当 LeJEPA 真正落地成端到端像素级世界模型：精读杨立昆团队的 LeWorldModel（LeWM）极简双损失架构，以及东京大学 TC-LeWM 如何用「时间中心化 SIGReg」把机器人操控成功率从 63.6% 拉到 83.8%。
coreIdeas:
  - LeWorldModel（LeWM）首次实现了「直接从原始像素端到端稳定训练 JEPA 世界模型」：全模型仅需两个损失项（下一步嵌入预测 + SIGReg）和单个超参，15M 参数单卡数小时即可训完，视觉规划比大模型底座快 48 倍
  - 但东京大学团队（TC-LeWM, 2026）在多任务机器人操控（LIBERO）上发现了 Raw LeWM 的隐藏缺陷：全局 SIGReg 会把方差预算优先分给「时间上持久不变」的背景/任务分量，反而挤压了承载机械臂与夹爪精细动态的「时间残差」
  - 只需把 SIGReg 改加在「时间中心化残差」上，TC-LeWM 就在不依赖外部预训练的前提下，把 LIBERO 平均成功率从 63.6% 暴涨至 83.8%，反超从零训练的 Diffusion Policy 与 OpenVLA
---

# 从理论到极简工程：LeWorldModel（LeWM）

在第 4 页中，我们拆解了杨立昆团队的 [LeJEPA](https://arxiv.org/abs/2511.08544)（[SIGReg 正则化]()）与浙大的 [SADL](https://arxiv.org/abs/2611.21596) 如何解决 [表征坍塌（Representation Collapse）]()。但此前绝大多数 JEPA 世界模型仍高度依赖预训练好的冻结视觉编码器（如 DINOv2 / V-JEPA 2）或复杂的 EMA 教师网络。

2026 年初，Lucas Maes、Quentin Le Lidec、Yann LeCun 与 Randall Balestriero 推出了 **[LeWorldModel (LeWM)](https://github.com/facebookresearch/lewm)**（*Stable End-to-End Joint-Embedding Predictive Architecture from Pixels*），把端到端像素级世界模型简化到了极致：

- **仅需两个损失项 + 单个超参**：完全扔掉像素解码器、EMA、stop-gradient 与预训练编码器，直接从原始像素联合训练编码器与动力学预测器，总损失只剩「下一步嵌入预测损失 + SIGReg 高斯正则化」两项，可调损失超参数从以往的 6 个砍到 **1 个**。
- **极致轻量与高速规划**：仅约 **1,500 万（15M）参数**，单张 GPU 几小时即可从零训完；在 2D/3D 连续控制任务中，其潜空间视觉规划速度比基于庞大基础模型的世界模型快出 **48 倍**。
- **物理直觉涌现**：在「物理惊奇度（Surprise）」探测中，LeWM 能可靠识别违背物理常识的异常画面。

# 落地机器人操控的新坑：持续分量挤压了动态残差

既然 `LeWM` 已经如此简洁高效，直接拿去训多任务机器人操控策略（例如 LIBERO 基准）会怎么样？

2026 年 7 月，东京大学松尾实验室（Chang Liu、Yutaka Matsuo 等）在 [TC-LeWM](https://arxiv.org/abs/2607.26924) 中通过蒙特卡洛分析揭示了一个极易被忽视的方差分配问题——**[持续分量 vs 残差方差偏置]()**：

对于一段机器人操作轨迹中的潜空间序列 $\{z_1, z_2, \dots, z_T\}$，每个时刻的表示可以拆解为「轨迹均值（时间上持久不变的背景、桌面布局、任务类型）」与「**[时间中心化残差（Temporally Centered Residuals）]()**（机械臂关节运动、夹爪开合、物体位移）」两部分：

$$
z_t = \underbrace{\bar{z}}_{\text{时间持久分量}} + \underbrace{(z_t - \bar{z})}_{\text{时间中心化残差 } \tilde{z}_t}
$$

这个式子揭示了 Raw LeWM 在多任务机器人场景下掉点的根源：**如果在全局原始嵌入 $z_t$ 上直接施加各向同性高斯正则（SIGReg），不同任务之间巨大的背景差异（$\bar{z}$）会吃掉绝大部分方差预算**，导致真正决定机器人精细操控的快速动态残差 $\tilde{z}_t$ 被严重压缩、分辨率大幅下降！

# TC-LeWM 的极简破局：把 SIGReg 改加在时间残差上

[TC-LeWM](https://arxiv.org/abs/2607.26924) 的改动干净利落到令人拍案叫绝：**不再对原始嵌入 $z_t$ 施加 SIGReg，而是改为对每条轨迹减去时间均值后的残差 $\tilde{z}_t = z_t - \bar{z}$ 施加 SIGReg**。

这样一来：
1. 不同任务之间的宏观簇边界得以完整保留，不再被硬塞进同一个单峰高斯球里造成表征混叠；
2. 编码器被迫把宝贵的方差与高维秩充分分配给「随时间变化的物理动力学与夹爪动作」。

在 **LIBERO** 机器人操控基准上的实测结果立竿见影：

| 模型 / 方法 | LIBERO 平均成功率 | 关键亮点 |
| --- | --- | --- |
| Raw LeWM（全局 SIGReg） | 63.6% | 多任务下背景持续分量吃掉方差，操控细节受限 |
| **TC-LeWM（时间中心化 SIGReg）** | **83.8%** | **Goal 子集提升 1.66 倍**，无需外部预训练反超从零训练的 Diffusion Policy 与 OpenVLA |

> 把第 4 页的浙大 `SADL` 和本页的东大 `TC-LeWM` 并排看，会发现 2026 年 JEPA 世界模型的演进已经进入极度精细的「**几何工程深水区**」：`LeWM` 证明了极简双损失能跑通，`SADL` 堵住了编码器到投影头的纵向供给漏斗，而 `TC-LeWM` 则解耦了多任务轨迹里的横向时间方差偏置。
