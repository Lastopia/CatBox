---
order: 1
date: 2026-12-22
description: 系统梳理大模型推理中 KV Cache 的全栈优化路线：从显存分页管理（PagedAttention）、架构级合并压缩（GQA / K=V Tied KV / DeepSeek MLA / CLA），到量化、稀疏与 NVMe SSD 分级卸载。
coreIdeas:
  - KV Cache 之所以吃爆显存与带宽，是因为 Prefill 会为全部 $N$ 个输入 Token 保存 $N$ 对 K/V（扔掉 Q），且在 Decode 阶段每生成一个新词都要重读历史全部 KV
  - 架构上「直接删掉 V」不可行（softmax 权重需要向量加权求和），但「合并 K 和 V（Tied KV / K=V）」可立减 50%，而 DeepSeek 的 MLA 用联合低秩潜向量 + Decoupled RoPE 可压掉 90% 以上
  - 工程落地是四层正交叠加：显存分页与前缀复用（PagedAttention / Prefix Caching）+ 架构级减法（GQA / MLA / CLA）+ 低精度量化 + 稀疏与跨介质卸载（NSA / MoBA / MFlashKV）
---

# 先把本质讲清：为什么 KV Cache 是双重瓶颈

假设用户输入 $N$ 个词，大模型生成过程分两步：
1. **Prefill（预填充，并行）**：$N$ 个词一次性并行算出 $N$ 个 $Q$、$N$ 个 $K$、$N$ 个 $V$。算完后 **$N$ 个 $Q$ 直接扔掉**，但**全部 $N$ 对 $K/V$ 必须原样存进 KV Cache**。
2. **Decode（解码，串行）**：每生成 1 个新词，只算这 1 个词的 $q, k, v$，把新 $k, v$ 追加进缓存，再用这个 $q$ 去和缓存里**所有历史 $K/V$** 做注意力。

因此 KV Cache 同时卡住 [HBM 显存的两项指标]()：
- **空间瓶颈（Capacity）**：并发量 × 上下文长度 × 层数一大，80GB HBM 瞬间被撑爆；
- **带宽瓶颈（Bandwidth）**：Decode 每吐 1 个词，都要把历史全部 KV Cache 从 HBM 搬进计算单元，算得少、搬得多。

# 第一层：显存管理与前缀复用（不改模型、零损精度）

- **[PagedAttention]()（vLLM）**：把连续显存约束改成「逻辑块 → 块表（Block Table）→ 非连续物理块」的虚拟内存分页管理，消除预分配内部碎片与外部碎片，把 HBM **空间利用率从不到 40% 提升到约 96%**，吞吐提升 2–4 倍。
- **[Prefix Caching]()（SGLang / RadixAttention）**：在多轮对话、System Prompt 与 Agent 场景下，借助块表的引用计数与写时复制（Copy-on-Write），让多个请求直接复用同一批公共前缀物理块，跳过重复 Prefill，大幅降 TTFT。

# 第二层：架构级压缩（把两套 KV 变得更少）

一个常见且直觉很好的问题：**「既然存两套 $K$ 和 $V$ 太占地方，能不能把 $V$ 去掉，只留 $K$？」**

- **不能直接删掉 $V$**：因为 $\text{softmax}(QK^\top / \sqrt{d})$ 只是一组标量概率权重，没有向量就没法加权求和、把信息传给下一层。
- **但可以「让 $K = V$」，或者「把 $K, V$ 压成一份潜向量」**！为什么传统设计要分开 $K$ 和 $V$？因为它们分工不同——$K$ 负责**匹配地址**（「什么查询该找我」），$V$ 负责**传递内容**（「匹配上之后传什么信息」）。但在追求极致性价比时，工程界走出了一条清晰的减法路线：

1. **减少头数：`MHA → MQA → GQA`**
   让多个 Query 头共享同一组 K/V 头。例如 Llama-3 70B 用 `GQA` 把 $n_{\text{kv\_heads}}$ 从 64 砍到 8，KV 显存直接缩为 **1/8**。
2. **合并 $K$ 与 $V$：[Tied KV ($K=V$)]() / GTA**
   ICML 研究 *Do Transformers Need Three Projections?* 发现训练好的模型中 $K$ 与 $V$ 有较高余弦相似度。直接共享同一套投影（只存 1 份），**KV Cache 瞬间再砍 50%**，且能与 GQA/MQA 正交叠加。后续 `GTA`（Grouped Tied Attention）进一步把同一组头的 K/V 绑定成一个共享状态。
3. **联合低秩压缩：DeepSeek [MLA（多头潜在注意力）]()**
   硬让 $K = V$ 多少会牺牲「地址与内容解耦」的表达能力。DeepSeek-V2/V3 的 `MLA` 给出了更优雅的解法：缓存时**只存 1 份极小的联合潜向量 $c_t^{KV}$**（外加极轻量的解耦 RoPE 向量 $k_t^R$），推理时通过可吸收的上投影矩阵在数学上还原出不同的 $K$ 和 $V$——在 **不强行等同 K/V** 的前提下，把 KV Cache 压缩掉 **90% 以上**！
4. **跨层共享：[跨层共享 KV（CLA / YOCO）]()**
   不再每一层都存一份独立 KV Cache，而是让相邻层甚至整段网络共用同一份 KV。

# 第三层：量化、稀疏与分级存储

这一层与本站 `稀疏注意力与长上下文` 笔记本直接打通：
- **KV Cache 低精度量化**：把 KV 从 FP16 压到 FP8 / INT8 / INT4，显存与 Decode 带宽直接减半甚至变 1/4（需配合离群值处理或分块缩放）。
- **稀疏注意力与驱逐**：详见 [01 从 FlashAttention 到 Attention Sinks](/CatBox/notebooks/稀疏注意力与长上下文/01%20长上下文的显存墙与硬件感知优化：从%20FlashAttention%20到%20Attention%20Sinks/) 与 [02 DeepSeek NSA 与 Kimi MoBA](/CatBox/notebooks/稀疏注意力与长上下文/02%20原生可训练稀疏注意力：DeepSeek%20NSA%20与%20Kimi%20MoBA%20的范式合流/)。
- **跨介质卸载（SSD Offloading）**：详见 [03 MiniMax MFlashKV 如何把 KV Cache 搬进 NVMe SSD](/CatBox/notebooks/稀疏注意力与长上下文/03%20模型与存储协同：MiniMax%20MFlashKV%20如何把%20KV%20Cache%20搬进%20NVMe%20SSD/)，用 MSA2 跨层预取掩盖读取延迟，将存储介质成本降低约 99.4%。

# 全栈 KV Cache 优化总览表

| 优化层级 | 代表方案 | 核心思路 | 显存 / 带宽收益 |
| --- | --- | --- | --- |
| 显存管理 | [PagedAttention]() | 块表分页映射，消除碎片 | 空间利用率 `<40% → ~96%`，吞吐 2–4× |
| 流量复用 | [Prefix Caching]() | 公共前缀块共享（CoW） | 跳过重复 Prefill，显著降 TTFT |
| 头数共享 | `MQA` / `GQA` | 多 Q 头共享少量 KV 头 | KV 缩小至 1/4 ~ 1/8（甚至 1/64） |
| K/V 合并 | [Tied KV ($K=V$)]() / `GTA` | 单层内合并 K、V 投影只存一份 | **立减 50%**，可与 GQA 正交叠加 |
| 联合低秩 | [MLA（多头潜在注意力）]() | 只存 1 份潜向量 + 解耦 RoPE | **压缩 90%+**，保住 K/V 表达解耦 |
| 跨层共享 | [跨层共享 KV（CLA / YOCO）]() | 多层共用同一份 KV Cache | 按共享组数成倍压缩 |
| 精度 / 稀疏 / 存储 | FP8 KV、`NSA`/`MoBA`、`MFlashKV` | 降位宽 / 少读块 / 卸到 NVMe SSD | 进一步突破单机 HBM 容量墙 |
