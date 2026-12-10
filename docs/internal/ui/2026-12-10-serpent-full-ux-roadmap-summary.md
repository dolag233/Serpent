# Serpent 全模块 UX 提案审查总览与分类路线图（2026-12-10）

> 基准提交：`d01fd126`（`dolag_dev`） · 日期：`2026-12-10`
> 覆盖范围：除已完成审查的「资产浏览界面（browse）」与「资产查看界面（viewer）」外的 **全部 9 大 UX 模块**。
> 方法论依据：`docs/internal/ui/0008-agent-ux-proposal-methodology.md` 与 `AGENTS.md`（步骤 1 源码清点 → 步骤 2 双路独立发掘 → 步骤 3 独立审查/驳回/归并/两段式排序 → 统筹跨模块终审与去重）。

---

## 1. 全量模块分解与全景数据

### 1.1 11 模块全景边界（含已完成 2 模块索引）

| 序号 | 模块标识 | 模块范围 | 状态 | 清点文档 | 提案文档 |
| ---: | --- | --- | --- | --- | --- |
| 0a | `browse` | 资产浏览画布、网格/瀑布流、筛选栏与多选 | 已完成（2026-12-09） | `existing-ux-features.md` | `2026-12-09-browse-ux-proposals.md` |
| 0b | `viewer` | 资产详情查看器、画布缩放/对比/标注与媒体播放 | 已完成+裁决（2026-12-09） | `existing-ux-features-viewer.md` | `2026-12-09-viewer-ux-proposals.md` / `2026-12-09-viewer-ux-review.md` |
| 1 | `left-sidebar` | 资源库切换器、系统入口、插件视图、文件夹/合集/智能合集树、折叠与宽度 | **本轮完成** | `existing-ux-features-left-sidebar.md` | `2026-12-10-left-sidebar-ux-proposals.md` |
| 2 | `right-sidebar` | Inspector 壳层、单/多选元数据编辑、标签网格、色卡/媒体技术信息、文件夹 Inspector、插件槽 | **本轮完成** | `existing-ux-features-right-sidebar.md` | `2026-12-10-right-sidebar-ux-proposals.md` |
| 3 | `workspace-shell` | 顶栏主菜单/窗控/参考浮窗、多标签页、面包屑与前进后退、全局搜索框、溢出菜单、通知栈与后台队列条 | **本轮完成** | `existing-ux-features-workspace-shell.md` | `2026-12-10-workspace-shell-ux-proposals.md` |
| 4 | `tag-management` | 独立标签管理全页：芯片网格、搜索/排序/分组、新建/重命名/合并/删除、AI 与人工标签分流 | **本轮完成** | `existing-ux-features-tag-management.md` | `2026-12-10-tag-management-ux-proposals.md` |
| 5 | `library-lifecycle` | 建库/切库/外部库迁移、导入冲突与进度、序列帧/在线链接、导出、查重/重连、链接转托管、回收站恢复 | **本轮完成** | `existing-ux-features-library-lifecycle.md` | `2026-12-10-library-lifecycle-ux-proposals.md` |
| 6 | `settings-center` | 设置壳层、通用/外观/浏览/快捷键、网络代理与白名单、WebDAV 云同步与远端库、关于/日志/更新日志 | **本轮完成** | `existing-ux-features-settings-center.md` | `2026-12-10-settings-center-ux-proposals.md` |
| 7 | `ai-and-automation` | 库级 AI 配置与规则/排错、语义搜索与嵌入模型、自动化脚本控制台与沙箱、MCP 客户端接入与审批 | **本轮完成** | `existing-ux-features-ai-and-automation.md` | `2026-12-10-ai-and-automation-ux-proposals.md` |
| 8 | `plugins-ecosystem` | 已安装插件管理/诊断/卸载/安全模式、社区市场与详情、权限信任提示、宿主扩展集成 | **本轮完成** | `existing-ux-features-plugins-ecosystem.md` | `2026-12-10-plugins-ecosystem-ux-proposals.md` |
| 9 | `browser-extension` | 扩展选项页与连接状态、拖拽径向/树状保存菜单、批量下载/截图/网页与视频收藏、保存气泡与失败反馈 | **本轮完成** | `existing-ux-features-browser-extension.md` | `2026-12-10-browser-extension-ux-proposals.md` |

### 1.2 本轮 9 模块 §14 自检指标汇总

| 模块 | 输入草稿 | §9.1 驳回（驳回率） | 合并后需求（规则+能力） | 已观察 / 假设（假设占比） | 已观察 Must | 待裁决 | 单一镜头最高占比 | 规则例外均值（上限≤3） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `left-sidebar` | 35 | 6（17.1%） | 22（8+14） | 11 / 11（50.0%） | 5 | 6 | 14.3% | 2.25（最大3） |
| `right-sidebar` | 33 | 3（9.1%） | 18（7+11） | 7 / 11（61.1%） | 4 | 5 | 12.1% | 2.14（最大3） |
| `workspace-shell` | 35 | 3（8.6%） | 18（7+11） | 10 / 8（44.4%） | 4 | 5 | 11.4% | 2.29（最大3） |
| `tag-management` | 34 | 2（5.9%） | 23（7+16） | 13 / 10（43.5%） | 8 | 6 | 11.8% | 2.00（最大2） |
| `library-lifecycle` | 35 | 5（14.3%） | 22（7+15） | 12 / 10（45.5%） | 5 | 5 | 11.4% | 2.29（最大3） |
| `settings-center` | 30 | 2（6.7%） | 26（7+19） | 11 / 15（57.7%） | 6 | 5 | 16.7% | 2.10（最大3） |
| `ai-and-automation` | 37 | 3（8.1%） | 19（7+12） | 10 / 9（47.4%） | 4 | 5 | 13.5% | ≤3（合规） |
| `plugins-ecosystem` | 36 | 2（5.6%） | 28（9+19） | 7 / 21（**75.0%**） | 3 | 5 | 11.1% | 2.00（最大2） |
| `browser-extension` | 33 | 2（6.1%） | 23（6+17） | 9 / 14（60.9%） | 5 | 6 | 15.2% | 2.17（最大3） |
| **9 模块合计** | **308** | **28（9.1%）** | **199（65+134）** | **90 / 109（54.8%）** | **44** | **48** | **均 < 17%** | **全部 ≤ 3** |

---

## 2. 统筹跨模块终审与二次过滤（Audit & Deduplication）

本节记录统筹审查对全部 18 份子产出做的自动合规检查、跨模块重叠消重与二次把关结果：

### 2.1 合规与真相源核验结果
- **路径与隐私脱敏**：18 份文档中 **0 处**泄露本机绝对路径；9 份现状清点中 **0 处**泄露源码路径或行号。
- **目标用户边界（§9.2）**：9 份提案文档留存条目中 **0 条**混入屏幕阅读器播报或全键盘 Tab 遍历等超范围无障碍改造。
- **工单真相源核验（`.beads/issues.jsonl`）**：共抽检 166 条 `Serpent-*` 工单引用；审查阶段主动识别并剔除了 2 个仅存在于人工验收清单文本、未在工单库查到的失效编号（`Serpent-bfsb`、`Serpent-103059`），并发现验收清单中 `SYNC-002` 一号两用冲突。
- **证据降级纠偏**：步骤 3 审查共将 10 条草稿自标「已观察」但缺少真实工单/清点支撑的条目降级为「假设」（`browser-extension` 5 条、`plugins-ecosystem` 2 条、`settings-center`/`workspace-shell`/`library-lifecycle` 各 1 条）。

### 2.2 跨模块重复/冲突消重（禁止重复立项）
1. **限时撤销倒计时口径冲突**：`left-sidebar R-01`、`right-sidebar R-03`、`settings-center R-05`、`browser-extension R-06` 写 5 秒，而 `tag-management R-02` 写 10 秒。**终审裁定**：统一收口到 `workspace-shell R-01` 全局通知栈底座，全应用统一为「单一口径倒计时（建议 5–8 秒）+ 鼠标悬停自动暂停倒计时」，不按模块各自硬编码。
2. **切库阻塞任务拦截重复**：`left-sidebar C-09`（切换器忙碌中断风险提示）与 `library-lifecycle C-03`（切库安全拦截展示阻塞任务明细与「完成后自动切换」）解决同一流程接缝。**终审裁定**：合并为一个端到端需求，以 `library-lifecycle C-03` 为主责，复用 `left-sidebar C-09` 的慢速/故障库脱困入口。
3. **窄空间插件控件溢出与故障隔离重复**：`right-sidebar R-06` 与 `plugins-ecosystem R-05` 共同约束插件在受限空间的溢出收纳与危险动作隔离。**终审裁定**：合并由同一套宿主扩展容器规范落地（见下方 `U-06`）。
4. **链接文件夹转托管双端联动**：`left-sidebar C-05`（右键入口）与 `library-lifecycle C-09`（弹窗内体积预检/缺项提示/过滤规则入口）属于同一 `Serpent-8e47de` 链路，建议同一迭代交付。
5. **高假设占比与范围扩张项二次收紧**：
   - `plugins-ecosystem` 假设占比高达 **75.0%**，除 7 项已观察机会外，其余社区市场筛选、本地开发重载等 21 项在未做用户验证前**禁止直接进入研发排期**。
   - `browser-extension` 中的批量抓图套件（`C-08`–`C-10`）与网页截图三模式（`C-11`–`C-13`）合计 >7.5 人周、均为假设且抬高 Chrome/Firefox 商店审核权限门槛，**终审建议显式冻结**，待 `D-03` 与商店上架节奏明确后再议。

---

## 3. 跨模块通用 UX 规则（由 65 条模块规则上收为 7 条全应用底座规则）

建议优先在全应用交互底座与组件层一次性对齐以下 7 条规则，避免 9 个模块各自重复实现：

| 统一编号 | 全应用通用规则 | 覆盖的模块规则/条目 | 核心可测标准 |
| --- | --- | --- | --- |
| **U-01** | **破坏性/批量写入的限时撤销与通知防丢** | `workspace-shell R-01`、`left-sidebar R-01`、`right-sidebar R-03`、`tag-management R-02`、`settings-center R-05`、`ai-and-automation R-05`、`library-lifecycle R-07`、`browser-extension R-06` | 批量写入或删除完成后提供统一直观回执（含数量与对象），带统一限时「撤销」按钮；悬停暂停倒计时；多条通知收敛防刷屏且不顶掉待撤销条。 |
| **U-02** | **长耗时后台任务的进度可见、可控暂停与收尾回执** | `workspace-shell R-02/R-03/R-04/C-11`、`right-sidebar R-01`、`tag-management R-07`、`settings-center R-01`、`ai-and-automation R-03`、`plugins-ecosystem R-03/R-08`、`browser-extension R-03` | 超过阈值（1–3 秒）的操作必须呈现分阶段进度与可取消/暂停出口；收起横幅与停止任务语义严格分离；收尾时若有跳过/失败提供可核对报告。 |
| **U-03** | **高危/高成本操作的前置影响预检与结构化确认** | `library-lifecycle R-01/R-02/R-05`、`tag-management R-05`、`ai-and-automation R-01`、`plugins-ecosystem R-04/R-06`、`settings-center R-07/C-11` | 执行删除、合并、覆盖导入、切换模型、卸载插件或高额批量 AI 前，先展示去重影响数/磁盘体量/权限变化摘要，且默认焦点停留在安全选项。 |
| **U-04** | **网络/同步/AI/插件/扩展报错的用户语言化与就地修复** | `settings-center R-02`、`ai-and-automation R-04`、`plugins-ecosystem R-01/R-09`、`browser-extension R-01`、`left-sidebar C-07`、`right-sidebar R-02` | 报错三段式：① 用户语言说明卡在哪个环节；② 提供一步修复出口（重试/重连/改设置/回退方案）；③ 技术错误码与脱敏日志折叠可一键复制。 |
| **U-05** | **表单与弹窗未保存草稿保护与失败保值** | `settings-center R-04`、`ai-and-automation R-02`、`plugins-ecosystem R-02`、`library-lifecycle R-07`、`tag-management R-06` | 显式保存表单或插件弹窗有未提交编辑时，切页/关闭/新弹窗抢占前必须拦截确认；提交失败保留全部草稿与当前选区供原地重试。 |
| **U-06** | **受限空间（窄窗/窄侧栏/浮窗）渐进折叠与无损收纳** | `workspace-shell R-05`、`left-sidebar R-08`、`right-sidebar R-06`、`plugins-ecosystem R-05`、`browser-extension R-05` | 窄窗/窄栏下顶栏控件、面包屑与插件按钮按优先级收纳至溢出菜单，保持最小可点击命中区，隔离破坏性按钮并确保核心导航/搜索仍可达。 |
| **U-07** | **跨面板离线链接文件夹与同步状态一致性** | `left-sidebar C-07/C-08/C-10`、`right-sidebar C-10/R-02`、`library-lifecycle C-04/C-09/C-14`、`settings-center C-10/C-11` | 离线/断联的链接文件夹与 WebDAV 同步状态在左侧栏、右侧栏、最近库列表与设置中心共享同一视觉语义，并就地提供重连/重映射/进度查看入口。 |

---

## 4. 分类高优路线图（仅收录「已观察机会 · Must 先做段」，按业务主题归类）

> 以下共 **44 项**（跨模块去重合并后为 **38 项独立交付**）均通过真相源证据核验（关联真实工单、验收清单或清点实证矛盾），且排在各模块 **Must / 先做段**。假设类需求严格隔离在各模块文档第二段，未混入本表。

### 主题 A：核心防丢与数据安全网（10 项）
1. **`workspace-shell R-01`**：全局通知栈撤销窗口保护与防刷屏收敛（底座，统一承接各模块撤销）
2. **`left-sidebar R-01`**：侧栏删除与移入回收站的原子回执与限时整批撤销
3. **`tag-management R-02`**：标签管理破坏性/批量写操作后顶中内联撤销（口径对齐 `U-01`）
4. **`tag-management R-05`**：标签批量删除与合并提交前去重受影响资产数汇总与高影响预警
5. **`library-lifecycle R-01`**：高危破坏性操作确认的结构化影响摘要、口径一致与防误触布局【复用/修复】
6. **`library-lifecycle R-02`**：大批量导入的拷贝前冲突预检与待决暂存防误触保护
7. **`library-lifecycle R-03`**：批量导入与外部库迁移存在跳过/降级/失败时的可核对收尾报告
8. **`library-lifecycle C-03` + `left-sidebar C-09`**：切库安全拦截展示当前阻塞任务明细与「完成后自动切换」（合并慢速/故障库脱困入口）
9. **`ai-and-automation R-01`**：不可逆或高成本 AI/语义/MCP 变更的前置影响预检与二次确认（批量 AI 阈值先过 `AI D-01`）
10. **`plugins-ecosystem R-02`**：插件弹窗未提交编辑防误关与防新弹窗抢占

### 主题 B：跨设备 NAS、链接文件夹与 WebDAV 云同步可靠性（9 项）
1. **`left-sidebar C-07`**：离线链接文件夹点击提供三分支恢复出口（重连/打开父目录/转托管）
2. **`right-sidebar C-10`**：文件夹 Inspector 明确展示托管/链接类型、外部源状态与原地重连
3. **`right-sidebar R-02`**：资产缺失/离线与断联状态在右侧栏清晰可见并提供原地处置出口
4. **`library-lifecycle C-14`**：跨设备打开含本机链接文件夹的 NAS 库提供集中式链接根目录重映射向导
5. **`left-sidebar C-10`**：顶栏同步图标实时区分同步中/待同步/失败与悬停进度
6. **`settings-center R-01`**：超过 3 秒的远端同步库拉取持续可见分阶段进度与安全取消
7. **`settings-center C-10`**：WebDAV 表单保存前一键测试连接与上传摘要
8. **`settings-center C-11`**：拉取远端同步库前预检目标目录非空与磁盘剩余空间
9. **`settings-center R-02`**：网络与同步连接失败按故障环节用用户语言分层报错并附修复动作

### 主题 C：高频整理、导航与检索提效（12 项）
1. **`left-sidebar C-01`**：文件夹分区上方按需显示的「快捷访问」收藏区
2. **`workspace-shell C-08`**：全局搜索框输入字段前缀弹出可点击的语法与字段补全菜单
3. **`workspace-shell R-04`**：后台队列全周期状态可见与四类队列一致控制【复用/扩展】
4. **`workspace-shell R-05`**：受限窗口下顶栏与子栏渐进折叠与无损收纳【复用/扩展】
5. **`right-sidebar R-01`**：右侧栏异步拉取、汇总与解析超阈值显式进度反馈与超时重试出口
6. **`tag-management R-01`**：AI 与人工标签来源可视区分、来源筛选与批量分流处置
7. **`tag-management C-01`**：按使用频次分桶快捷筛选（0 次孤儿标签 / 低频标签）
8. **`tag-management C-02`**：合并弹窗源标签点选保留与重名一键并入
9. **`tag-management C-06`**：新建标签框支持逗号/换行一次批量创建
10. **`tag-management C-16`**：长标签悬停全称展示与重命名框自适应展开
11. **`tag-management R-03`**：从浏览页导航后退返回标签管理页时保留搜索、排序、滚动与选区上下文
12. **`settings-center C-04`**：快捷键冲突一键解绑替换与直达冲突项定位

### 主题 D：AI / MCP、插件生态与诊断排障（6 项）
1. **`ai-and-automation C-10`**：MCP 客户端配置格式选择前置至「复制连接」旁，无需展开高级设置【复用/扩展】
2. **`ai-and-automation C-11`**：MCP 客户端支持就地「重新生成令牌并复制」，保留名称与权限档位
3. **`ai-and-automation R-04`**：AI 与语义失败/限制报错的用户语言化与直达修复出口
4. **`plugins-ecosystem R-01`**：插件故障与校验失败给出可读原因、日志抽屉与一键脱敏诊断复制
5. **`plugins-ecosystem R-04`**：卸载插件跨入口一致披露关联数据体积并提供可选清理
6. **`right-sidebar R-06` + `plugins-ecosystem R-05`**：极窄宽度与多插件共存时的空间溢出治理、最小命中区与故障隔离
7. **`settings-center C-17`**：诊断日志按级别/模块筛选与高频重复警告折叠

### 主题 E：浏览器扩展采集闭环（5 项）
1. **`browser-extension R-04`**：连续保存气泡垂直堆叠与失败保护，受限页面以工具栏角标兜底回执
2. **`browser-extension R-02`**：全类型右键采集入口（含在线网页/视频）统一展开目标文件夹树并联动最近目录
3. **`browser-extension C-01`**：工具栏图标点击弹出「连接状态、目标库与快捷采集面板」（首版按轻量状态面板落地，扩展范围过 `EXT D-01`）
4. **`browser-extension R-03`**：长耗时单文件传输持续展示进度与取消入口（批量段待 `EXT D-03`）
5. **`browser-extension R-01`**：保存失败反馈与就地恢复（人话归因 + 阶段区分 + 重试/改存在线链接）

---

## 5. 集中待裁决清单（48 项归类为 6 组产品拍板议题）

以下议题存在真实产品权衡或与既有设计决议存在边界张力，在产品负责人拍板前，关联提案均保持「待裁决」状态不抢先改交互：

1. **核心术语与信息架构边界（9 项）**
   - 「托管文件夹」是否统一改称「库内文件夹」或「普通文件夹」（`left-sidebar D-05`）；「打开/导入/外部库/素材包」术语收口（`library-lifecycle D-01`）；多标签跳转动词「筛选 vs 搜索」（`tag-management D-03`）。
   - 智能合集定位（`left-sidebar D-02` / `Serpent-5nk`）；标签工作区坚守扁平还是引入轻量分组（`tag-management D-01`、`D-06`）；右侧栏是否扩大职责引入合集/路径/空目录引导（`right-sidebar D-03`）；自定义主题边界与全局偏好包关系（`settings-center D-02`、`D-04`）。
2. **导航、快捷键与窗口布局（8 项）**
   - `⌘B / Ctrl+B` 归属单切左栏还是双栏（`left-sidebar D-01`）；树形分区 `+` 建根目录 vs 行内建子级方案（`left-sidebar D-03`）；左侧栏收起后边缘悬停浮层误触容忍度（`left-sidebar D-06`）。
   - 顶栏仅「置顶」还是「置顶+紧凑参考双态」（`workspace-shell D-01`）；子范围搜索扩搜切页 vs 原地预览（`workspace-shell D-02`）；Windows 关闭行为是否加设置开关（`workspace-shell D-03`）；固定标签跨区拖拽规则（`workspace-shell D-05`）；标签页常驻新建框 vs 按需展开（`tag-management D-02`）。
3. **多选与元数据语义（6 项）**
   - 多选标签是否突破「仅共有交集」增加「部分共有标签」（`right-sidebar D-01`）；多选色卡隐藏 vs 标明主选来源（`right-sidebar D-02`）；精灵图开关露出策略（`right-sidebar D-05`）。
   - 低频标签桶边界 1 次 vs 1–2 次（`tag-management D-04`）；AND 交集为 0 时置灰还是允许跳转（`tag-management D-05`）；记住的冲突策略提示是跳设置还是就地重置（`library-lifecycle D-05`）。
4. **通知、撤销与后台任务载体（6 项）**
   - 多选全成功是否全弹撤销通知（`right-sidebar D-04`）；全局通知栈 3 条上限与高优错误/撤销条冲突策略（`workspace-shell D-04`）；AI 失败阻塞弹窗 vs 轻提示口径（`ai-and-automation D-03`）；后台任务工具栏悬浮卡 vs 点击弹窗（`ai-and-automation D-04`）；批量 AI 覆盖重分析快照保留深度（`ai-and-automation D-05`）；扩展气泡是否允许拦截点击承接原地操作（`browser-extension D-02`）。
5. **安全、权限与同步边界（11 项）**
   - 同步库链接文件夹是否先加「不同步」标识（`left-sidebar D-04`）；失效最近库保留重定位 vs 自动删除（`library-lifecycle D-02`）；文件夹导出素材包格式边界（`library-lifecycle D-03`）；链接过滤规则入口露出策略（`library-lifecycle D-04`）。
   - 内存临时凭据降级出口安全边界（`settings-center D-01`）；资产页复位是否波及白名单（`settings-center D-03`）；白名单精确主机 vs 通配域名（`settings-center D-05`）。
   - 批量 AI 预检阈值与模型范围（`ai-and-automation D-01`）；MCP 完全权限是否按库收窄（`ai-and-automation D-02`）；受限插件是否允许默认安装后即启用（`plugins-ecosystem D-01`）；未授信资源库插件开库批量审批弹窗去留（`plugins-ecosystem D-02`）。
6. **插件生态与浏览器扩展路线边界（8 项）**
   - 插件跨范围迁移配置隐私边界（`plugins-ecosystem D-03`）；声明式插件弹窗记忆参数作用域（`plugins-ecosystem D-04`）；顶栏插件按钮溢出优先级（`plugins-ecosystem D-05`）。
   - 扩展工具栏面板轻量 vs 综合定位（`browser-extension D-01`）；批量抓图与网页截图是否纳入下阶段及商店审核取舍（`browser-extension D-03`）；扩展无状态中转 vs 本地待发队列（`browser-extension D-04`）；在线收藏是否遵循跳窗/选中偏好（`browser-extension D-05`）；网页浮层建子文件夹与拖拽克制触发策略（`browser-extension D-06`）。

---

## 6. 建议推进顺序（3 个波次）

1. **第一波（底座与止血，预计直接消除最高频工单摩擦）**：
   - 先落 **U-01（`workspace-shell R-01` 通知栈与撤销底座）** + **U-04（用户语言分层报错）** + **主题 B（NAS/离线链接恢复与 WebDAV 拉取进度/预检）** + **主题 A（导入前冲突预检与高危确认结构化）**。
2. **第二波（高频效率与 AI/插件/扩展闭环）**：
   - 推进 **主题 C（左侧栏快捷访问、全局搜索语法补全、标签管理 8 项 Must、快捷键冲突一键替换）** + **主题 D（MCP 复制前置与令牌轮换、插件故障日志与卸载清理、诊断日志筛选）** + **主题 E（扩展工具栏状态面板、在线收藏目录树、气泡堆叠与失败恢复）**。
3. **第三波（先决策/先验证，再研发）**：
   - 集中过一遍第 5 节 6 组待裁决项；对高 RICE 假设项（如侧栏拖拽边缘滚动 `left-sidebar R-02`、多标签防误关 `workspace-shell R-06`、右侧栏合集归属 `right-sidebar C-08`、AI 样本试跑 `ai-and-automation C-01`、脚本空跑预演 `ai-and-automation C-08`）按各模块文档第 6.1 节配好的轻量验证任务先验证、后立项。
