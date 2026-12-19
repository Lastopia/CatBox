---
order: 4
date: 2026-12-14
description: 像 git diff 一样对比两个大模型：精读 Anthropic 的 Sparse Crosscoders 与 NeurIPS 2025 的去伪影改进，看清微调和对齐究竟在模型内部新增了什么。
coreIdeas:
  - 传统 SAE 每次只能看单一模型的单层激活，既无法追踪跨层延续的同一特征，也无法直接对比「预训练基座」与「对话对齐模型」的内部差异
  - Sparse Crosscoders 同时读写多个层或多个模型的激活空间，学习一套共享特征字典，把「模型差分（Model Diffing）」变成了神经网络版的 `git diff`
  - 后续研究（Minder et al., NeurIPS 2025）指出，标准 $L_1$ Crosscoder 容易把「激活时机偏移」误判为微调新增特征，通过 BatchTopK 与 Latent Scaling 才真正分离出纯粹的拒绝回答、虚假信息检测等对话专属机制
---

# 为什么我们需要神经网络版的 `git diff`

在软件工程里，想知道一次版本更新改了什么，跑一行 `git diff` 就一目了然。但在大模型安全与对齐研究中，当我们把一个预训练基座（Base Model）经过 SFT 和 RLHF 变成对话模型（Chat/Instruct Model）后，如果模型突然学会了拒绝危险请求、或者偷偷染上了奉承（Sycophancy）与隐蔽欺骗，**我们怎么知道微调到底在内部新增了哪些电路，又改写了哪些旧特征？**

第 1 页介绍的标准 [稀疏自编码器（SAE）]() 干不了这件事：如果你给 Base 和 Chat 各自独立训一个 SAE，两套字典的特征编号和方向完全对不上号，根本没法直接做减法。

# Sparse Crosscoders：跨层与跨模型的共享字典

2024 年 10 月，Anthropic 在 [Sparse Crosscoders](https://transformer-circuits.pub/2024/crosscoders/index.html) 中给出了极具优雅感的解法：**不再给单层或单个模型单独建字典，而是把多个层（或两个不同模型）的 [残差流]() 激活拼接起来，用同一个共享稀疏字典联合编码，再各自解码重构**。

以对比基座模型 $A$ 与对齐模型 $B$ 的 [模型差分（Model Diffing）]() 为例，给定同一输入在两个模型中的激活 $x^A, x^B$，Crosscoder 计算共享稀疏特征 $f$ 并分别用两套解码向量 $d_i^A, d_i^B$ 重构：

$$
\hat{x}^A = \sum_i f_i \, d_i^A, \qquad \hat{x}^B = \sum_i f_i \, d_i^B
$$

这个式子最巧妙的地方在于**解码向量的相对范数（Relative Decoder Norm）**：
- **共享特征（Shared Features）**：$\|d_i^A\| \approx \|d_i^B\|$，说明这个概念在基座和对话模型里几乎一模一样。
- **基座独有特征（Base-Only）**：$\|d_i^A\| \gg \|d_i^B\| \approx 0$，说明微调后被压制或遗忘的续写偏好。
- **对话独有特征（Chat-Only）**：$\|d_i^B\| \gg \|d_i^A\| \approx 0$，直接定位出微调与对齐阶段新长出来的行为开关（例如拒绝有害请求、助手人设、多轮对话格式控制）。

除了跨模型差分，Crosscoder 还能把**跨层延续的同一特征**（比如从第 3 层一直活到第 15 层的专有名词特征）合并成一个全局特征，大幅简化第 2 页中 [归因图]() 的冗余连线。

# 关键纠偏：克服 $L_1$ 稀疏伪影，揪出真正的「微调新增特征」

Crosscoder 刚提出时，大家以为只要看 $\|d_i^B\| / (\|d_i^A\| + \|d_i^B\|)$ 接近 1 的特征，就找到了微调新学到的全部知识。但 NeurIPS 2025 的论文 [Overcoming Sparsity Artifacts in Crosscoders](https://arxiv.org/abs/2504.02922) 泼了一盆极其宝贵的冷水：

研究者在 `Gemma 2 2B`（Base vs Chat）上发现，标准 $L_1$ 损失训练出的 Crosscoder 会产生大量 **[稀疏伪影（Sparsity Artifacts）]()**——把很多「基座模型本来就有、只是在对话模型里触发频率或强度变了」的特征，误标成了 `Chat-Only` 假阳性！

为了剔除假阳性，论文引入了两项核心改进：
1. **[BatchTopK 稀疏约束]()**：用整个批次内的 Top-$K$ 激活替代传统 $L_1$ 惩罚，消除 $L_1$ 偏好把高频率偏移特征塞进「单模型专属槽位」的数学偏差。
2. **Latent Scaling 验证**：在推理期冻结特征方向，单独拟合每个特征在两个模型中的最优缩放系数，严格区分「全新涌现的对齐特征」与「仅仅是激活幅度变化的旧特征」。

| 对比维度 | 早期 $L_1$ Crosscoder | 改进版 BatchTopK + Latent Scaling |
| --- | --- | --- |
| 判别依据 | 仅看解码向量范数比值 | 联合考察重构贡献与跨模型最优缩放比 |
| 假阳性问题 | 易把「触发时机偏移」误判为 Chat-Only | 大幅过滤伪影，精准锁定真正的新增对齐特征 |
| 发现的真实对齐机制 | 混杂大量普通语义与格式特征 | 清晰分离出安全拒绝触发器、虚假信息检测、个人隐私边界等专属电路 |

> 至此，《大模型可解释性》的前四页已经完整覆盖了**「单层特征拆解（SAE）→ 跨层电路追踪（归因图）→ 原生清洁与权重反编译（Goodfire & SPD）→ 跨模型对齐审计（Crosscoders）」**四大核心支柱。
