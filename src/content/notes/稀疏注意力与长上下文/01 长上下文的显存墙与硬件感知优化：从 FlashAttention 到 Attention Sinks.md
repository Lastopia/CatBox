---
order: 1
date: 2026-12-10
description: 为什么长上下文不是「算力不够」而是「显存带宽不够」？从 FlashAttention 的 IO 感知分块到 StreamingLLM 的注意力汇点，梳理长上下文优化的第一阶段。
coreIdeas:
  - 标准自注意力在序列长度 $N$ 上具有 $O(N^2)$ 的计算与显存复杂度，但现代 GPU 上真正的瓶颈往往是 HBM 显存带宽而非 Tensor Core 算力
  - FlashAttention 通过分块（Tiling）与在线 Softmax，在不改变任何数学结果的前提下消除了 $N \times N$ 注意力矩阵的 HBM 读写
  - 推理阶段的 KV Cache 膨胀催生了事后稀疏与驱逐（如 StreamingLLM 的 Attention Sinks），但事后剪枝无法加速训练，且容易在长程检索中掉点
---

# 长上下文真正的敌人：显存墙与 KV Cache

标准 Transformer 自注意力的计算公式看似简洁：

$$
\text{Attention}(Q, K, V) = \text{softmax}\!\left(\frac{QK^\top}{\sqrt{d}}\right)V
$$

这个式子表示：每个查询词元 $Q$ 都要和历史所有键 $K$ 计算相关性并做加权求和，时间与显存复杂度都随序列长度 $N$ 呈平方级 $O(N^2)$ 增长。

但在 GPU 真实硬件上，拖慢长上下文的往往不是矩阵乘法的浮点算力，而是 **[HBM 与 SRAM]() 之间的显存搬运带宽**：
- **训练与预填充（Prefill）阶段**：如果把巨大的 $N \times N$ 注意力分数矩阵写回 HBM 再读出来做 Softmax，带宽立刻成为瓶颈。
- **自回归解码（Decode）阶段**：每生成一个新词元，都要把历史全部的 [KV Cache 瓶颈]() 从 HBM 搬进片上缓存，导致算术强度极低、GPU 算力大量空转。

# 第一步突破：FlashAttention 的精确 IO 感知优化

[FlashAttention](https://arxiv.org/abs/2205.14135) 没有做任何近似，而是用 [IO 感知分块计算]() 彻底改写了注意力的执行方式：
1. 把 $Q, K, V$ 切成能完整放进高速片上 SRAM 的小块（Tiling）。
2. 利用「在线 Softmax（Online Softmax）」技巧，在 SRAM 内部边分块计算边动态修正归一化分母，**从头到尾不把 $N \times N$ 矩阵写回 HBM**。
3. 反向传播时不存巨大的中间注意力矩阵，而是用前向存下的统计量在 SRAM 里现场重算，以极小算力换取巨大的显存节省。

FlashAttention 把长上下文的**常数项与显存占用**优化到了极致，但它本质上仍是全注意力（Full Attention），当上下文拉长到 128K 甚至 1M token 时，$O(N^2)$ 的理论计算量依然难以承受。

# 第二步尝试：事后稀疏与 Attention Sinks

为了打破 $O(N^2)$，2023—2024 年涌现了大量「推理期事后稀疏（Post-hoc Sparse Attention）」方法，其中最具代表性的是 [StreamingLLM](https://arxiv.org/abs/2309.17453)。

研究者发现了一个反直觉的现象——[Attention Sink]()：无论文本有多长，大模型都会把大量注意力权重分配给**序列最开头的几个词元**（即使它们毫无语义）。一旦滑动窗口把开头几个词元丢掉，困惑度就会瞬间崩溃；只要保留「开头几个 Sink 词元 + 最近滑动窗口」，模型就能稳定生成数百万 token。

| 优化路线 | 代表工作 | 是否近似 | 能否加速训练 | 核心局限 |
| --- | --- | --- | --- | --- |
| 硬件精确优化 | [FlashAttention](https://arxiv.org/abs/2205.14135) | 精确无损 | 能（降显存提速） | 仍是 $O(N^2)$，超长序列计算量依然爆炸 |
| 推理事后稀疏 | [StreamingLLM](https://arxiv.org/abs/2309.17453) / 各类 KV 驱逐 | 近似有损 | 不能（仅推理） | 丢弃历史中段信息，无法完成大海捞针与跨文档推理 |

> 这就引出了 2025 年最关键的范式转折：**既然推理时要稀疏，为什么不在预训练阶段就让模型原生学会「硬件对齐的稀疏注意力」？** 下一页我们拆解 DeepSeek 的 NSA 与 Kimi 的 MoBA。
