---
order: 2
date: 2026-12-10
description: 深度对比 2025 年原生可训练稀疏注意力的两座里程碑：DeepSeek 的硬件对齐三分支架构 NSA 与 Moonshot/Kimi 的 MoE 路由式分块注意力 MoBA。
coreIdeas:
  - 传统稀疏注意力「理论 FLOPs 少、实际跑得慢」的根源在于非连续显存访问，以及训练（全注意力）与推理（稀疏剪枝）之间的分布割裂
  - DeepSeek NSA 用「粗粒度块压缩 + 细粒度动态选块 + 局部滑动窗口」三条并行分支，实现硬件对齐的原生端到端预训练，效果甚至反超全注意力
  - Moonshot MoBA 遵循「Less Structure」原则，把 MoE 路由思想直接搬进注意力矩阵，让模型自主把查询路由到最相关的 KV 块，并支持全注意力与稀疏注意力无缝切换
---

# 为什么「事后剪枝」输给了「原生可训练稀疏」

上一页提到的各类推理期 KV 驱逐和静态稀疏模式，在真实生产环境中普遍撞上了两堵墙：
1. **训练—推理割裂**：模型在预训练时习惯了看全局全注意力，推理时突然强行遮住 90% 的历史 token，必然导致复杂推理和长程检索掉点。
2. **理论加速 ≠ 真实加速**：如果稀疏模式是按单个散落 token 挑选的，GPU 在 HBM 里做随机离散读取（Non-coalesced Memory Access）的开销甚至比直接算全注意力还慢。

2025 年 2 月，DeepSeek 与 Moonshot（Kimi）几乎同时发布了两篇标志性的 [原生可训练稀疏注意力]() 论文——[Native Sparse Attention (NSA)](https://arxiv.org/abs/2502.11089) 与 [MoBA](https://arxiv.org/abs/2502.13189)，共同确立了「**按块（Block）路由 + 硬件对齐 Kernel + 端到端预训练**」的新标准。

# 路线一：DeepSeek NSA——三分支动态分层稀疏

[Native Sparse Attention (NSA)](https://arxiv.org/abs/2502.11089) 把长上下文里的信息需求显式拆解为三条并行分支，并通过可学习的门控权重 $g_t^c$ 将三路输出融合：

$$
o_t^* = \sum_{c \in \{\text{cmp}, \text{slc}, \text{win}\}} g_t^c \cdot \text{Attn}\!\left(q_t, \tilde{K}_t^c, \tilde{V}_t^c\right)
$$

这个式子表示：当前查询 $q_t$ 同时读取三路特征——**全局压缩块（$\text{cmp}$）**提供宏观大意、**动态精选块（$\text{slc}$）**提供高精度的关键历史片段、**局部滑动窗口（$\text{win}$）**保证紧邻上下文的语法连贯，最后由门控动态加权汇总。

NSA 能在 64K 长度上实现**前向、反向、解码全生命周期真实加速**，秘诀在于彻底的硬件对齐：
- 以连续的块（Block）为单位做内存加载，完美契合 GPU 的 SRAM 连续读写特性。
- 在 [GQA 分组查询]() 维度上让同一组内的多个查询头共享选中的 KV 块，极大拉高片上算术强度，避免内存带宽受限。

# 路线二：Kimi MoBA——把 MoE 路由搬进注意力

与 NSA 精心设计三分支结构不同，Moonshot 团队的 [MoBA](https://arxiv.org/abs/2502.13189) 信奉 [Less Structure 原则]()：**尽量少给模型塞人工先验，让模型自己学会把注意力分配到哪几个历史块。**

MoBA 的做法干净利落，几乎就是把混合专家（MoE）的路由机制直接平移到了注意力层：
1. 将长达百万 token 的 KV 历史均匀切分成连续的块（Block），每个块用平均池化算出一个「块摘要向量」。
2. 每个查询 $q_t$ 计算与所有历史块摘要的内积，用 Top-$k$ 路由选出最相关的 $k$ 个历史块（同时强制保留当前所在块以保证因果性与局部连贯）。
3. 只对选中的块执行标准精确注意力，且可以在训练/推理中**无缝在全注意力与稀疏注意力之间切换**。

# NSA vs MoBA：同源异构的深度对比

| 维度 | DeepSeek [NSA](https://arxiv.org/abs/2502.11089) | Moonshot [MoBA](https://arxiv.org/abs/2502.13189) |
| --- | --- | --- |
| 设计哲学 | 显式分层先验（压缩 + 选块 + 滑窗） | [Less Structure 原则]()（纯 MoE 式块路由） |
| 额外参数 | 含块压缩 MLP 与三分支融合门控 | 几乎无额外可学习参数，复用原注意力投影 |
| 存量模型兼容 | 强调从零原生预训练以发挥最大威力 | 可与全注意力无缝切换，更易从存量长文模型继续训练 |
| 硬件落地 | 定制 Triton Kernel，在 GQA 组内共享选块 | 融合 FlashAttention 与 MoE 路由优化，已用于 Kimi 生产环境 |

> 从 [FlashAttention](https://arxiv.org/abs/2205.14135) 的精确 IO 优化，到 [StreamingLLM](https://arxiv.org/abs/2309.17453) 的事后驱逐，再到 NSA 与 MoBA 的硬件对齐原生稀疏，长上下文架构终于走完了**「降带宽 → 减计算 → 原生端到端可训练」**的完整闭环。
