---
order: 2
date: 2026-12-25
description: 承接 KV Cache 优化，深入多卡推理调度的两大核心引擎：用 DistServe 的 PD 分离彻底消除预填充与解码的互相干扰，用 EAGLE-3 投机解码把显存带宽瓶颈转化为并行验证的算力优势。
coreIdeas:
  - 传统混部推理系统把 Prefill（计算密集 GEMM）与 Decode（显存带宽密集 GEMV）塞在同一批 GPU 上，导致长 Prompt 预填充频繁卡顿正在解码的请求，尾延迟（TPOT）剧烈抖动
  - DistServe（OSDI 2024）将 Prefill 与 Decode 物理拆分到独立 GPU 池，分别定制并行策略与批大小，在严格 TTFT/TPOT SLO 约束下将系统有效吞吐（Goodput）最高提升 7.4 倍
  - 针对 Decode 阶段「算得少、搬得多」的带宽墙，EAGLE-3 通过融合目标模型浅/中/深多层特征与 Training-Time Test，用极轻草稿头一次猜出多个 Token 再由大模型并行验证，实现最高 6.5 倍无损加速
---

# 多卡混部的隐形杀手：Prefill 与 Decode 互相打架

在上一页我们解决了 KV Cache 的显存空间与压缩问题。但即使显存装得下，把 Prefill 和 Decode 混在同一组 GPU 上跑（Colocated Serving），依然会撞上三道调度死结：

1. **严重的阶段干扰**：Prefill 是大矩阵乘法（[GEMM vs GEMV]() 中的 GEMM，算力密集），Decode 是矩阵-向量乘（GEMV，显存带宽密集）。只要一个长 Prompt 进来做 Prefill，正在同一张卡上跑 Decode 的几十条请求就得被迫排队，导致 TPOT 尾延迟瞬间飙升。
2. **并行策略互相掣肘**：Prefill 想要高算力低首字延迟（TTFT），往往偏爱张量并行（TP）；Decode 想要大 Batch Size 摊薄权重读取带宽，更看重显存容量与吞吐。混部只能被迫折中。
3. **Goodput 严重受损**：为了同时守住 TTFT 和 TPOT 两条 SLA 红线，混部系统往往不得不大幅压低并发或过度堆卡。

# 破局一：DistServe 与 PD 分离（消除干扰，榨干 Goodput）

OSDI 2024 的里程碑论文 [DistServe](https://arxiv.org/abs/2401.09670) 提出了彻底的 **[PD 分离（Prefill-Decode Disaggregation）]()** 架构——把 Prefill 实例和 Decode 实例放到**不同的物理 GPU 池**上：

- **Prefill 池**：专心压低 TTFT，独立配置最适合大矩阵计算的并行度，绝不拖累任何正在解码的请求。
- **Decode 池**：专心拉高 Batch Size、稳住 TPOT，享受极度平滑的解码流水线。
- **带宽感知的 KV Cache 传输**：Prefill 算完后，通过高速互联（NVLink / RDMA / InfiniBand）把生成的 KV Cache 异步传给对应的 Decode 节点。DistServe 专门设计了拓扑感知的放置算法，让跨机 KV 传输开销远小于消除干扰带来的收益。

在严格的双重 SLO（TTFT + TPOT）约束下，DistServe 相比最先进混部系统实现了最高 **7.4 倍的有效请求吞吐（Goodput）**，或在同等吞吐下将延迟 SLA 收紧 **12.6 倍**。

# 破局二：EAGLE-3 投机解码（把 GEMV 变回 GEMM）

就算做了 PD 分离，Decode 池本身依然受限于 HBM 显存带宽——每搬运一遍 70B 权重只算出 1 个词，GPU 算力利用率极低。

**[投机解码（Speculative Decoding）]()** 的核心巧思是「**小草稿快写，大模型批量改卷**」：用极轻量的草稿模型连续猜出未来 $\gamma$ 个 Token，再一次性送给目标大模型做**并行前向验证**（把原本的 1-token GEMV 变成了 $\gamma$-token GEMM，几乎不增加额外显存带宽读取！），数学上保证输出分布 **100% 无损**。

2025 年的 [EAGLE-3](https://arxiv.org/abs/2503.01840) 把这一技术推向了新高度：
1. **打破数据扩展瓶颈**：前代 EAGLE/EAGLE-2 强迫草稿头去预测目标模型的顶层特征向量，导致加大数据量收益很快见顶。EAGLE-3 放弃特征预测约束，改为**直接预测 Token**。
2. **多层特征融合**：不再只看目标模型最后一层（偏重单一预测），而是同时融合目标模型的**浅层、中层、深层语义特征**，让草稿头拥有远超前代的预测准确率。
3. **[Training-Time Test]()**：在训练草稿头时直接模拟多步自回归草稿—验证循环，消除训练与推理分布错位。

**实测效果**：EAGLE-3 相比标准自回归解码实现最高 **6.5 倍加速**（比 EAGLE-2 再快 1.4–1.8 倍），且集成进 **SGLang / vLLM** 后，即便在大 Batch Size 生产场景下依然带来约 **1.38 倍**的真实吞吐提升。

# 多卡推理调度的闭环拼图

| 优化手段 | 核心解决的瓶颈 | 本质机制 | 典型收益 |
| --- | --- | --- | --- |
| KV Cache 优化（第 1 页） | HBM 显存容量墙 + 碎片 | PagedAttention / GQA / MLA / SSD 卸载 | 显存利用率 ~96%，压缩 KV 50%–99% |
| [DistServe](https://arxiv.org/abs/2401.09670)（PD 分离） | Prefill 与 Decode 混部干扰 | 物理拆池 + 独立并行度 + 拓扑感知 KV 传输 | 严格 SLO 下 Goodput 最高 **7.4×** |
| [EAGLE-3](https://arxiv.org/abs/2503.01840)（投机解码） | Decode 阶段 GEMV 算力空转 | 多层特征融合草稿 + 目标模型并行无损验证 | 最高 **6.5×** 延迟加速，大 Batch 吞吐 **1.38×** |
