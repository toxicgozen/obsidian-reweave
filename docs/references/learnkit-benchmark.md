# LearnKit 参考与分界记录

本文记录 2026-12-12 在 Nagare vault 试跑 **LearnKit**（Obsidian FSRS 闪卡插件）后的真实观察、与 `obsidian-reweave` 的设计分界，以及后续遇到多卡堆、AI 辅导等需求时可回顾的参考点。

**结论**：`obsidian-reweave` 从 Day 1 直接采用自己的零侵入约定，**不维护 LearnKit 语法兼容代码**（不解析 `Q |` / `CQ |` / `^learnkit-` 块 ID）。LearnKit 仅保留为产品与交互选型的参考标杆。

## 为什么 Day 1 直接分道扬镳

| 维度 | LearnKit 实测现状 | Reweave 选定的边界 |
| --- | --- | --- |
| **笔记侵入性** | 需双写 `Q \| ... \|`、`A \| ... \|`、`CQ \| ... \|`（漏行尾 `\|` 即解析失败），同步时向笔记写入 `^learnkit-xxxxxxxxx` 块 ID | **完全零侵入**：只读解析现有词汇笔记正文（如加粗目标词 + 子列表译文），不向 `.md` 写入任何插件标记 |
| **本地音频** | 闪卡渲染器将 `![[...]]` 硬编码转为 `<img>`，嵌入 `.mp3` 显示裂图；内置浏览器 TTS 机读感重，云端语音需独立 API Key | 直接使用 Obsidian `metadataCache` + `getResourcePath` 播放本地 `.mp3`，离线可用、零密钥，正面隐藏文件名防泄题 |
| **前端与主题** | 自带完整重型前端（`main.js` 约 4.4 MB、独立玻璃主题与大量配置项） | 原生 `ItemView` + `MarkdownRenderer`，100% 跟随当前 Obsidian 主题 |
| **防泄题** | 默认顶部标题栏显示词条文件名（需手动开启 `hideSessionTopbar`） | 复习正面默认隐藏文件名、路径、标签、音频文件名与无障碍标签泄漏，并提供独立专注标签页 |
| **状态与跨机同步** | 集中式插件状态与调度目录，未面向“双机常开 + Dropbox 同步”设计冲突恢复 | 私有目录下按 Session 追加 JSONL（`.obsidian/plugins/obsidian-reweave/reviews/YYYY/MM/<sessionId>.jsonl`），可重放、低冲突 |

## 后续值得回头参考的 LearnKit 能力

当 Reweave 后续演进到对应阶段时，可将 LearnKit 作为对照样本（仅参考交互与边界取舍，不照搬其重型实现）：

1. **多卡堆与过滤范围（对应 Reweave v0.2）**
   - LearnKit 支持 `filterQuery`、`pinnedDecks`、`treatFolderNotesAsDecks` 与 `siblingMode`（同笔记派生卡分散间隔）。
   - Reweave 的对应路径：**分类分堆归原生标签 + Obsidian Bases（`.base`）**，v0.2 通过官方 `registerBasesView` 直接消费 Bases 视图结果，不自建卡堆树或查询 DSL；`siblingMode` 的同词识义/语境同日防连出策略可在后续按需参考。
2. **学习界面与节奏控制（对应 #4 迭代）**
   - LearnKit 提供 `dailyNewLimit` / `dailyReviewLimit`、`showGradeIntervals`（评分按钮显示下次间隔）、`enableSkipButton`、`hideSessionTopbar` 等细项。
   - Reweave 首版仅保留高价值项：间隔预览、Skip / 标疑不调度、撤销、翻卡自动播音开关与每日上限。
3. **AI 辅导 / Coach 入口（对应 #8）**
   - LearnKit 内置 `studyAssistant`（弹窗聊天、多模型供应商配置、Note Review 与自动制卡），重复维护了供应商鉴权与聊天 UI。
   - Reweave 保持**离线刷卡不依赖任何模型供应商**；AI 追问与跨天诊断交由外部 Skill / Coach 读取插件只读历史并由用户确认提交，仅在未来确有必要时对比弹窗侧栏体验。
4. **统计与掌握度展示（对应 #8 / 可视化阶段）**
   - LearnKit 按主题层级计算单一百分比阈值（红/黄/绿）。
   - Reweave 约定把**实际独立答出表现、FSRS 估计可回忆概率与词库覆盖率**分开展示，避免用单一模糊分数掩盖选题原因。
