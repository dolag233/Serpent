# Serpent 项目状态

- **2026-11-29 Windows 剪贴板稳定性、链接文件夹排序与查看器双击全屏（人类验收通过）**：① [win32-file-clipboard.ts](../../src/main/win32-file-clipboard.ts) 为 `OpenClipboard` 增加有界退避重试（总计 150ms）并记录成功写入序号快照，[file-clipboard.ts](../../src/main/file-clipboard.ts) 移除 `win32` 原生路径前的预清空及破坏性的三次 `writeBuffer` 覆写回退，新增 `CLIPBOARD_WRITE_FAILED` / `CLIPBOARD_READ_FAILED` 提示，定向 9 文件 209 项单测（含 Windows 跨进程 ~25ms 占用恢复）通过；② [NavigationSidebar.tsx](../../src/renderer/NavigationSidebar.tsx) 与 [folder-drag-drop.ts](../../src/renderer/folder-drag-drop.ts) 为链接根及虚拟子目录补齐 `custom` 模式同级拖拽插队与持久化（禁止跨父级重排并拦截托管文件夹插到虚拟子目录旁）；③ [AssetPreviewModal.tsx](../../src/renderer/AssetPreviewModal.tsx) 为图片/GIF/序列/视频画面增加双击切换全屏，排除控件与 3D/文本/文档视图；②③ 定向 5 文件 70 项单测通过，两轮均经定向 ESLint 0 errors 与 `tsc --noEmit` 通过。用户于 2026-11-29 确认全部三项验收通过（`CLIPBOARD-WIN32-055`、`NAV-LINKED-CUSTOM-ORDER-056`、`VIEWER-DBLCLICK-FULLSCREEN-057`）；Electron E2E、packaged 与 macOS 未执行。

- **2026-11-19 主视图交互与新建库位置选择（`Serpent-aa43fc`，待人类验收）**：文件和文件夹名称在编辑时能从 F2 已选文字内起拖；创建库进度从确认位置后开始；主视图空白菜单可在当前可写目录新建文件夹。最终 Windows 后台 Electron 6 项通过，定向单测 247 项通过后对最终卡片调整重跑 3 项通过。新增 `CARD-RENAME-046`、`LIBRARY-CREATE-PICKER-047`、`CANVAS-CREATE-FOLDER-048`。见 [QA](qa/2026-11-18-browse-feedback-qa.md)。

- **2026-11-17 可见窗口几何/挂载通知（`Serpent-f4622e`，待人类验收，用户要求本轮后停止）**：虚拟索引复用有界rectAt、平铺外槽采用已预留bodyHeight，严格ID/index与边缘/旧发布回退。真实parity发现缓存窗口commit后缺后继report，通知干预保持位置不变即可恢复；补postcommit冒泡信号复用80ms coalescer，旧库帧加ID+generation fence。通知mutation RED/GREEN、三个owner mutation三RED/GREEN，最终5文件34passed、定向lint0errors/1旧warning，类型仍既有CLIP四错。读取样本15,423/20,978降至812/808；无计数普通A/B帧P95 10.9→10.5、21.3→21.9ms，无稳定帧收益结论。最终当前构建两真实源plain与强化parity通过，91次同步报告/2133项及12checkpoint全0差异、每点实际解码≥90%，新产物清理、工作区Electron0。新`CANVAS-VISIBLE-045`待用户确认，前台/视觉/packaged/macOS等未验证；整体性能未完成，按用户要求暂停，不再扩新方向，未提交推送。见[开发记录](development/2026-11-17-viewport-published-geometry.md)、[QA](qa/2026-11-17-viewport-published-geometry-qa.md)、[独立审查](reviews/2026-11-17-viewport-published-geometry-review.md)。

- **2026-11-17 隐藏原生GPU测量校准（`Serpent-21e80c`，测量增量）**：确认旧软件offscreen不能代替前台GPU；原生隐藏窗口虽background=false仍实测约1Hz，现仅显式测试启用1像素每30帧稀疏捕获并先校准帧时钟，全程隐藏、最终stop/ack0。两真实源滚动P95约16.4/28.0ms、末页25/25解码，仍非整体流畅。CPU及trace提示样式/图层与重复几何读取；远跳前、四次远跳后两种历史的侧栏显示/隐藏控制均未改善，不启动无证据的目录树重做。直接24项和定向lint通过，typecheck仅既有CLIP四错；不宣称新增产品提速。下一增量`Serpent-f4622e`复用虚拟布局几何，当前实施中，前台/packaged/macOS未验证，未提交推送。见[测量记录](development/2026-11-17-native-gpu-measurement.md)、[几何上报方案](implementation/2026-11-17-viewport-published-geometry.md)。

- **2026-11-17 切库关闭通知所有权（`Serpent-2e903e`，待人类验收）**：交替侧栏入口实测再次捕获返回库身份/卡片全空；原App把旧close排在同ID重开后，仅按ID错误清理。独立Renderer控制器复用view generation，在收件、队列执行与preview await后核对；旧算法六项中四RED，修复后相关八文件67passed，单一Luna独立六项通过且双轴无确定阻断。含修复的候选/原入口/候选/原入口四轮真实15,465项生命周期均passed，返回25/25解码、RAF九成498–525ms；两轮staging退出约2.1秒仍未解释。最后重新构建候选后真实A/B普通旅程37.0/30.3秒passed，创建88/74ms，P95 24.1/31.8ms，不称稳定帧收益。类型mock两处新错误已修，最终仅其他CLIP四项；事件缺origin token的transport边界、当前owner异常路径及前台/原实例/packaged/macOS未验证，软件offscreen不等于GPU帧率。新`LIBRARY-CLOSE-VIEW-044`待用户确认，整体目标不关闭，未提交推送。见[开发记录](development/2026-11-17-library-closed-view-ownership.md) / [独立审查](reviews/2026-11-17-library-closed-view-ownership-review.md)。

- **2026-11-17 侧栏事件提交边界（`Serpent-6f7d47`，待人类验收）**：独立边界以默认memo完整比较数据，函数转发仅读当前已提交处理器；scope对象防A→B→A旧异步drop复活，Suspense候选不提前发布，复用三个展开控件。真实同窗口Precise Sidebar49→4，但普通B34.1/39.5ms无稳定帧收益。隐藏测试核实软件offscreen，前台GPU、OS物理drop等未验证；最终生命周期失败先撤回，随后发现并修正旧close所有权，完成稳定RED/GREEN、四轮实际切库及候选源码重建两源实际解码，`NAV-BOUNDARY-043`恢复待人类验收，未标用户通过。最终相关67项、定向lint通过，类型仍其他CLIP四错；单一独立双轴无确定阻断。未改Main/Worker、不跑无关后端门禁，未提交推送。见[开发记录](development/2026-11-17-sidebar-committed-boundary.md) / [独立审查](reviews/2026-11-17-sidebar-committed-boundary-review.md)。

- **2026-11-17 真实大库生命周期与末尾缺图诊断（无新增产品改动）**：隔离只读源A/B各完整退出重启与菜单切库，默认及自有备份48h过期两分支共4次passed，所有新产物退出后清理。默认返回首个九成解码采样681/645ms，过期分支1011/2269ms；后者含自动化前置等待，只是采样上界，需预先逐帧观测，不能当解码耗时或持续空白。旧库恢复阶段max1ms、adopt7ms，未证实历史回填根因；备份max302/183ms，ACK/强杀未观察。末尾两张PNG/JPG在首次immediate报告26–32ms后开始、222/252ms结算，额外1秒同ID均实际解码，不支持任务永久挂起；普通滚动数据不包含额外等待。定向lint与helper4项通过，无Main/Worker改动、不跑无关后端门禁；整体`Serpent-3kfe`继续，前台/原实例同负载/packaged/macOS未验证，未提交推送。见[生命周期记录](development/2026-11-17-real-library-lifecycle-measurement.md)与[缺图时序](development/2026-11-17-incremental-justified-geometry.md)。

- **2026-11-17 平铺行几何增量重用与目录外观子树（`Serpent-47cc35`，待人类验收）**：提取既有行算法，按immutable entry引用重算变化行、复用其余widths，线性补offset且保留旧快照；React-owned snapshot用条件state重试，Suspense中断不污染缓存。真实B行构造80418→24次；最终普通B滚动P95两轮31.3/32.5ms（旧最近37.1），末页25/25解码；A23.5ms且55ms长任务、末页23/25，不称全源提速。AppearanceGlyph默认memo保留，通用Icon memo因无额外帧收益撤回；最终校准滚动加一次目录创建Glyph2/Icon14535/Sidebar49次，插桩帧数据不当A/B。最终当前构建两模式底部预览/返回/缩放实际解码通过，9文件55项和定向lint通过；类型仍旧CLIP四错。单一独立双轴审查无确定阻断，`CANVAS-GEOMETRY-042`待用户确认；前台按用户要求未执行，packaged/macOS/长期内存、>20k chunked与整体性能未收口。按Renderer分层不跑后端门禁，未提交推送。见[开发记录](development/2026-11-17-incremental-justified-geometry.md) / [审查](reviews/2026-11-17-incremental-justified-geometry-review.md)。

- **2026-11-17 新可见预览空槽与 OIIO 准入增量（`Serpent-fe5da4`，待人类验收）**：同成员重排保留最新 CASE rank；可唤醒有界 worker group 复用旧波空槽、保持旧任务所有权，合并可见报告且不累计预算；OIIO 原子取得既有单槽和共享字节预算，等待者不再预占内存。受控排序与 OIIO RED/GREEN、断开实际 wake 的 mutation RED/恢复 GREEN；定向21项、暂停/主次等34项、OIIO派发2项、完整库可用性240+1skip、当前标准20k mixed3项通过。真实两源当前构建三个隐藏Windows Electron旅程通过，照片源同28张末跳两秒23/28→28/28，九成803/995ms；另一源四跳550–806ms。照片滚动P95仍37.1ms，原实例长期内存、前台、packaged/macOS未验证，不能称整体性能完成。单一独立双轴审查无确定阻断，index层直接竞态断言缺口如实保留；`MEDIA-VISIBLE-041`待用户确认，工单保持进行中；类型仍既有CLIP四项错误，定向lint通过，未提交推送。见[设计](implementation/2026-11-17-media-wave-admission.md) / [开发记录](development/2026-11-17-media-wave-admission.md) / [审查](reviews/2026-11-17-media-wave-admission-review.md)。

- **2026-11-17 AI 连接测试占用后台许可增量（`Serpent-db9f4f`，待人类验收）**：遗漏分支改用既有 `runWithoutAdmission`，不改lane/并发/15秒超时。旧实现受控pending稳定RED，修复后定向3文件18项通过。真实两源隐藏Windows Electron延迟供应商响应5秒，目录创建5154→57ms、4834→134–656ms，导航/历史5038/5062ms→3.5–34.7ms，均早于网络响应。A完整旅程1 passed；B带探测的旅程三次在25%跳点两秒仅23/28图片解码而失败。补记batch-ready后确认末批ready约2092ms、bind2110ms、decode2161ms，优先追查生成/可见调度，另建`Serpent-fe5da4`，不是已证实的Renderer投影延迟；无探测的一轮通过但可见集合不同，不称flaky解决。`AI-CONNECTION-040`待用户确认；前台、packaged/macOS未执行，P0未关闭，未提交推送。见[开发记录](development/2026-11-17-ai-connection-probe-admission.md)。

- **2026-11-17 封面节点周转诊断（无新增产品改动）**：匿名MO+CDP trace两源各两轮通过，最终滚动结束25/25与30/30图片实际解码；静止周转0，四秒滚动insert40/remove35–39、峰值30，未见明显挂载风暴，暂不扩大原图保留范围。五项直接单测覆盖输出约束与真实DOM移除；trace有扰动、初始页位置不等于四次跳后同集合，不据此关闭整体性能。见[诊断记录](development/2026-11-17-canvas-cover-churn-diagnostic.md)。

- **2026-11-17 当前实例严重卡顿：FBX 解析与错误范围增量（`Serpent-f8b568`，待人类验收）**：现场本地开发实例约15,434项，缩略图10,412排队/0运行，单FBX领取64次；独立只读复现同步parse约2秒、WASM64→1,691.56MiB且free后不降。已改为单任务串行解析线程、退出后结算；局部capacity终态失败，真正host资源压力保留结构code/errno并退避；修复取消后新调用加入旧single-flight的交错，资源失败不在Renderer重走FBXLoader。最终同一241MB真实输入隐藏Windows Electron，解析中浏览p95/max3.3/3.5ms，错误文案、图片实际解码和正常FBX均通过；共2 passed。相关unit36、协议定向3、Worker23、FFmpeg定向1、库可用性240+1skip、20k mixed3通过，定向lint通过；类型仍4项其他CLIP错误。`FBX-QUEUE-038`/`FBX-VIEWER-039`待用户确认；单一独立Luna的结构ENOMEM审查阻断已修复并增量复核无剩余确定阻断。原实例Renderer约6GiB的全部来源、长期滚动/原库同负载/packaged/macOS/人工前台未验证；该大模型本身仍超出现有转换能力，不称全面兼容或整体优化完成。最终测试新产物清理，误启动未完成unit suite的未知产物不冒称全部核清；旧拒绝目录未重试。本轮未提交推送，见[开发记录](development/2026-11-17-fbx-capacity-and-live-stall.md)与[审查](reviews/2026-11-17-fbx-capacity-and-live-stall-review.md)。

- **2026-11-17 当前性能增量收尾，整体优化按用户要求停止（`Serpent-c1371a`）**：普通primary满波时独立唤醒既有secondary，竞争期单任务领取，actual visible/pending门禁及urgent普通wake保留；未扩native并发。新Worker回归1 passed（测试7.82秒）、既有13项passed，定向lint通过；真实online与native两源共4次passed，约100张预览时palette由0到75/74。窗口增加809/828ms含导入，不称primary吞吐提速；A仍有1,202ms慢点、B滚动p95仍35.1ms。`MEDIA-FAIRNESS-037`待人类验收；前台/原实例/packaged/macOS/真实proxy与20k标准基线本轮未验证，类型仍4项其他CLIP错误。最终成功新产物与源码快照已清理；6个失败测试目录删除被自动审批拒绝，保留且未绕路重试。Reporter rearm与固定SQL成本仅留设计，不再继续实施；未提交推送、不关闭总体性能目标。见[开发记录](development/2026-11-16-media-primary-secondary-fairness.md) / [独立审查](reviews/2026-11-16-media-primary-secondary-fairness-review.md)。

- **2026-11-16 在线派生等待诊断（`Serpent-e73d04`，未实施新调度）**：两真实源隐藏Windows Electron观察各1 passed / 25.6、17.5秒，101/100个唯一图片artifact核实；两窗palette领取/完成均0。照片源6个完整快照palette queued3→93、running0，primary同时推进，队列未暂停。只读轮询不直接抢占/续期idle，但UI可见请求与primary交接各自贡献仍待分解，不认定无限饥饿。代理未触发，产品并发/fairness未改；新产物正常清理，无提交推送。见[在线结果与限制](development/2026-11-16-derived-media-throughput-audit.md#在线观察的实际结果)。

- **2026-11-16 浏览器滚轮诊断追加（`Serpent-7582e4`，部分证据）**：首版CDP合成滚动两源均未产出有效值，不归因为产品崩溃；替代mouseWheel完整15秒截止、6项单测与定向lint通过。当前构建真实照片源隐藏Windows Electron 1 passed / 26.2秒，80事件/4,101ms实际滚动1,600px，帧p95/max38.6/57.4ms，29/30图片解码；四跳仍有超过1秒慢点，单轮不作新提速对照。未操作前台或OS物理输入。新一轮产物正常清理；首版两个失败catalog的删除被自动审批在派发前拒绝（仅返回blocked by policy），保留且不绕路重试。详见[开发记录追加](development/2026-11-16-offscreen-navigation-rows.md#原生输入诊断的失败记录)。

- **2026-11-16 普通目录行按需渲染（`Serpent-7582e4`，待人类验收）**：只有普通NavRow加auto及既有定高intrinsic尺寸；focus-within/插入线保持visible，编辑和合集递归外壳保留。Sidebar44项、定向lint通过；当前构建真实15,465项交互1 passed / 19.0秒，1,045行中961行内容确实跳过，Tab/focus/定位、托管目录F2、插入线事件与25/25图片解码通过。首轮两源普通旅程无稳定提速，已保留不理想数据；随后同构建可见/auto/auto/可见四轮均passed，滚动p95中位数55.7→46.35ms（16.8%），不是整体目标完成。程序化滚动不等于原生输入；前台、原生滚轮/OS drop、辅助技术、原实例同负载及packaged/macOS未验证。独立Luna无静态阻断，`NAV-RENDER-036`待用户确认；全仓类型仍4项其他CLIP错误。新产物清理、未提交推送。见[开发记录](development/2026-11-16-offscreen-navigation-rows.md)与[独立审查](reviews/2026-11-16-offscreen-navigation-rows-review.md)。

- **2026-11-16 链接目录索引增量（`Serpent-e2e778`，待人类验收）**：Sidebar按不可变摘要数组建立first-match Map，删除每行完整find；44项单测验证当前summary操作和线性getter预算，定向lint通过，单一独立Luna无具体阻断。当前源码重建后两真实源带profiler/不带profiler各1 passed，显式等待目录加载、远跳位置及实际图片解码；普通滚动A/B p95为19.3/46.3ms，不能算作Map前后提速，B仍明显卡顿。导航可见的contain候选四窗只有约1–3ms收益，未落地产品CSS；短invalidation/selector诊断补齐且严格区分统计开销与普通运行。`NAV-LOOKUP-035`待用户确认；前台、原实例同负载、packaged/macOS未验证，copy/import替换交错缺专门覆盖，类型仍4项其他CLIP错误。新产物清理、未提交推送，下一阶段继续屏幕外目录和在线媒体任务等待。见[开发记录](development/2026-11-16-linked-sidebar-lookup.md)与[独立审查](reviews/2026-11-16-linked-sidebar-lookup-review.md)。

- **2026-11-16 画布测量与重排所有权增量（`Serpent-47cc35` / `Serpent-48191b`，待人类验收）**：viewport observer不随几何callback身份变化重建；hold拒绝/取消路径统一终结，显式缩放先废弃旧preview恢复generation再交接。前者相关55项、后者43项Renderer测试通过，单一独立Luna无具体阻断；当前构建28,930项真实隐藏Windows Electron双布局底部查看、实际解码、返回和自然缩放断言完成。普通对照有小幅帧改善，但样式树总耗时未降，不能宣称整体CPU节省。新诊断：加载1,045目录行后导航9,576节点，同尺寸canvas四窗p95可见29.8→临时隐藏22.8→恢复29.7→再隐藏22.4ms；目录渲染是下一项可测贡献，尚未落地优化。`CANVAS-OBSERVER-033` / `CANVAS-REFLOW-034`待用户确认，前台按要求未执行，packaged/macOS及原库同负载未验证。全仓类型仍4项其他CLIP错误；新产物清理，未提交推送，整体目标继续。见[测量记录](development/2026-11-16-canvas-layout-measurement.md)、[重排记录](development/2026-11-16-preview-reflow-ownership.md)及[独立审查](reviews/2026-11-16-canvas-layout-and-reflow-review.md)。

- **2026-11-16 文件夹提交可见性增量（`Serpent-f6df4d`，待人类验收）**：提交响应直接更新托管/链接目录和后代，旧 summary 以投影 epoch/view token 隔离；编辑会话防重与迟到结果分离。单一 Luna 审查发现的当前 linked scope 读取失败错判已导航已修正，App adapter 抽入独立 hook。50 项 Renderer 单测通过；当前构建两组真实素材隐藏 Windows Electron 各 1 passed：创建 input→DOM 106–137→29–47 ms、161–349→66–132 ms，nav summary 7→4，browse open 仍14。卡片/侧栏/active descendant rename 与图片解码、UI/API/owned disk 真实旅程 1 passed / 21.7 秒。切换/解码无稳定提速，照片库仍有长任务，不关闭整体性能与原实例工单。`FOLDER-CREATE-031`/`FOLDER-RENAME-032` 待用户确认；前台按要求未执行，原库同负载、packaged/macOS 未验证。全仓类型仍4项其他CLIP错误；定向lint本范围零错误、一条既有警告。本轮新产物清理，未提交推送。见[开发记录](development/2026-11-16-folder-interaction-visibility.md)与[独立审查](reviews/2026-11-16-folder-interaction-visibility-review.md)。

- **2026-11-16 媒体全部暂停边界修复（`Serpent-1deebf`，待人类验收）**：持久库级模式约束自动生产/领取，指定恢复与重试只允许精确任务；复用既有面板并保留空队列控制。单一 Luna 找到的旧 explicit 泵吞恢复、旧 revision 截重试均已修正，23 项 Worker 与 218 项投影/handler 测试通过，20k mixed 3 passed。真实 28,930 资产隐藏 Windows Electron 1 passed / 50.2 秒：106 项完成后暂停 518 项，ACK 21 ms，暂停和完整正常退出重启后两段 8 秒无新自动工作；精确图片重试解码、恢复其他资产生成通过。最终门禁结果见开发记录；全仓类型仍有其他 CLIP 轨道 4 项既有错误，未提交推送。`MEDIA-PAUSE-030` 待用户确认；前台、用户原库升级同负载、packaged/macOS 未执行。一个超时 scheduler fixture 清理被自动审批拒绝，未重试该目标；最终 Electron 与 mixed 新建产物清理成功。整体性能目标继续，不能把本次暂停修复当成导航加速结论。见[开发记录](development/2026-11-16-media-queue-pause-boundary.md)与[独立审查](reviews/2026-11-16-media-queue-pause-review.md)。

- **2026-11-16 真实离屏完成内存补证（`Serpent-df0ec0`，进行中）**：15,465 个真实资产的隐藏 Windows Electron 自然耗尽 1 passed，计得 10,059 个唯一离屏 ready artifact，固定页前后16/16解码；2,522/5,002项时 Renderer私有255.43/256.19MiB，idle90秒281.07MiB、JS40.90MiB。未复现历史多GiB增长，但idle仍缓慢上升，长期平台/3D/导航历史未验证，不关闭P0。实际匿名堆图已解析，6项纯测与定向lint通过；类型仍4项CLIP既有错误。首次暂停pilot失败，发现全部暂停后自动补队继续，新增`Serpent-1deebf`，后续修复见本页媒体暂停条目；本轮无产品缓存/GC变化。目录与进程已清理，未提交。见[开发记录](development/2026-11-16-real-thumbnail-memory-investigation.md)与[独立复核](reviews/2026-11-16-real-thumbnail-memory-review.md)。

- **2026-11-16 尺寸探测跟随当前需求（`Serpent-00a35e`，待人类验收）**：独立尺寸队列只保留所有consumer最新focused/visible集合，旧未领取项可跳过，共享read不因另一窗口移开而取消。coordinator8项、Worker/handler21项通过；完整库可用性238 passed/1 skipped，20k mixed3 passed。真实28,930项隐藏Windows Electron八连跳前后各1 passed：读头175→119、metadata写182→117，末页首图374→238ms、九成791→682ms；普通四跳仍有更慢点、最大帧也有波动，未证明全局稳定提速。单一Luna双轴无已证实阻断；定向lint零错误零警告，全仓类型仍有其他开发4项既有错误。`PREVIEW-LATEST-028`待用户确认，前台按要求未执行，packaged/macOS/原库升级同负载未验证，整体性能仍进行中。新隔离产物finally清理，前轮已被拒绝目标未触碰；未提交推送。见[开发记录](development/2026-11-16-latest-visible-dimension-probes.md)。

- **2026-11-16 冷可见页尺寸与持续滚动补图（`Serpent-7d664f`，待人类验收）**：修订级在途 header 共享、canonical metadata 复用、有界 I/O、逐项完成；可见报告改为固定 80ms cadence。追加同值投影幂等、有界通知去重、版本化帧队列与匹配 summary 后重放 source route。Worker13、既有thumbnails3、Renderer基础27/追加最终40、库可用性238 passed/1 skipped、20k混合3 passed。真实28,930项隐藏Windows Electron受控前后各1 passed：滚动新增地址0→32，冷整屏没有稳定明显提速结论；追加最终当前源码1 passed：首图387/236/199/302ms、九成779/573/496/862ms、四秒新增地址35、帧p95 19.0ms，创建可见177ms。十次重复通知0次计数请求、真变化1次。单一Luna双轴发现的离线/过时结果、排队revision与未知slot route缺口已修正，最终无本范围其他具体阻断；桌面特定revision交错未单独触发，compact无revision几何限制保留。定向lint零错误一条既有警告，typecheck受其他开发四项错误阻断。`PREVIEW-COLD-027`待用户验收；旧安装版已退出，原库升级后同负载未测，前台按要求未执行，packaged/macOS未执行。11个状态文件495字节及早期8个失败fixture删除被自动策略拒绝；最新隔离库/输出已清理。整体`Serpent-3kfe`未完成，未提交推送。见[开发记录](development/2026-11-16-cold-visible-image-dimensions.md)。

- **2026-11-16 虚拟画布重复渲染增量（`Serpent-47cc35`，待人类验收）**：滚动按挂载/实际可见成员变化更新 React，保留每次精确锚点快照、同步窗口响应及原 overscan。Renderer 定向 36 项通过；只读真实源树 28,930 项隐藏 Windows Electron 两轮独占对照，脚本 CPU 样本分别减少约 48%、34%；补强实际跳点/九成解码断言后的最终 HEAD/优化各 1 passed，帧 p95 18.9→18.7ms，图片跳转没有稳定提速。Luna 独立双轴无产品代码阻断，补审的测试证据缺口已修正重跑；全仓类型检查受其他开发文件四项错误阻断。用户要求不做 Computer Use，packaged/macOS 未执行。当前运行旧版实例导航问题保留 `Serpent-jpxsz`，整体性能 `Serpent-3kfe` 未完成。见[开发记录](development/2026-11-16-virtual-viewport-render-membership.md)。

- **2026-11-07 GitHub #90 同步中保存与连接误报（`Serpent-76e277`，待人类验收）**：已修正连接探测在 Worker 独占同步队列中按 Main 发送时刻超时、手动同步期间重复安排自动同步、旧同步完成覆盖新绑定及丢失轮询/卡片设置。真实 WebDAV 服务另暴露根集合 OPTIONS 不列 PUT 却允许子文件 PUT 的误判，现只读探测仅确认访问与认证，实际写权限在同步时验证。首轮定向单测 74 项、Worker 集成 21 项、新增驱动定向 11 项及合成隐藏 Electron 1 项通过；真实服务隐藏 Electron 1 项通过：64 MiB 传输期间设置页保存 132 ms、上传 2 项、状态正确且独立远端目录验证删除。原反馈「保存中」旧版阻塞点缺日志；用户现有库、前台 Computer Use、发布包及 macOS 未验证。见[开发记录](development/2026-11-07-issue-90-sync-save-state.md)与清单 `SYNC-SAVE-001`。

- **2026-10-31 瀑布流 Shift 连续阅读选择（`Serpent-9d3244`，功能验收通过）**：按卡片上沿 y、同高 x 的视觉顺序选择连续区间；撤回旧的中心点矩形规则。普通/虚拟布局共用已发布几何，统一范围 resolver 处理反向、重复 Shift、Ctrl/⌘+Shift 和文件夹跨界；程序设置 anchor 可覆盖旧鼠标 anchor。用户指定 luna extra high 完成实现/测试/自审，主 agent 独立复核无代码阻断。定向 Renderer 单测 6 files / 45 passed；未运行后端、全量或 Electron 门禁。真实 Computer Use、Windows 原生窗口、macOS 与 packaged 平台证据未执行。新清单 `SELECT-MASONRY-RANGE-001` 已验收通过，旧 `SELECT-014` 保留历史记录并撤回旧规则。见[开发记录](development/2026-10-31-masonry-shift-reading-order.md)和[QA](qa/2026-10-31-masonry-shift-reading-order-qa.md)。

- **2026-10-31 Issue #75 大库导航与 OIIO 路径修复（待用户验收）**：OIIO 统一字面路径并纠正失败分类，按版本有界恢复旧失败；链接目录 v60 完整快照与根计数分片投影取代读路径递归枚举，合并并发导航，修复 maintenance/status 到达顺序导致 primary 查询等待。资源库底线 236 passed / 1 skipped，定向 222 passed / 2 skipped，忽略/导入准入补充 15 passed，类型/定向 lint 通过；当前源码隐藏 Electron 2 passed，含 JPG 原图、TGA/TIFF 解码及完整退出后源离线重启。20,000 混合媒体基线 3 passed；150,000 元数据冷导航并发 271 ms、热 p95 1 ms、最大事件循环间隙 33 ms。单一 luna 独立双轴审查无代码阻断。真实用户库、原 JPG 空白案例、原会话 54 秒同环境复测、macOS/慢盘/packaged/Computer Use 未验证。新增验收项 `MEDIA-OIIO-PATH-001`、`PERF-LINKED-NAV-001`、`LINKED-EMPTY-RESTART-001`；工单保持进行中，未提交/发布。见[开发日志](development/2026-10-31-issue-75-development-log.md)、[QA](qa/2026-10-31-issue-75-qa.md)、[审查](reviews/2026-10-31-issue-75-review.md)。

- **2026-10-24 后台预览活性与小图直出修复（`Serpent-7b6c0a`，独立审查与用户功能验收通过）**：已修复可见缩略图波结束后不接续普通后台主泵、失败重试唤醒被活跃窄队列吞掉、已知小图占满 LIMIT 前候选，以及尺寸就绪事件未投影 source 路由。`npm run test:library-availability` 9 files / 234 passed / 1 skipped；最终调度竞态 Worker 测试 1 passed，Renderer unit 20 passed，真实 Electron 480×480 PNG/模型解码 E2E 1 passed；全仓 lint 0 errors（7 warnings），typecheck 通过。最终 20k 刷新在隔离 fixture 建库时遇 Windows `LIBRARY_CLEANUP_FAILED` / `EPERM`，残留临时目录访问被拒；`verify:mainline` 因 lint 无法遍历该残留目录而未完成。较早版本 20k 指标保留在开发记录，不能作为最终代码状态通过证据。Computer Use 非激活截图为纯黑，未形成独立视觉证据；用户于 2026-10-24 确认功能验收通过；packaged/完整退出重启/真实用户库/NAS/SMB 未验证。实现未覆盖设计中的统一协调器、keyset discovery cursor 与活性 watchdog，不标记整体方案完成。见[开发记录](development/2026-10-24-preview-queue-liveness-development-log.md)、[QA](qa/2026-10-24-preview-queue-liveness-qa-report.md)、[独立审查](reviews/2026-10-24-preview-queue-liveness-review.md)和[根因设计](implementation/2026-10-24-preview-queue-liveness-design.md)。

- **2026-10-20 缩略图与视频 proxy 加速方案（尚未实施）**：已核查当前 LibraryService 的 FFmpeg/ffprobe 跨库单槽位、默认受限线程，以及 Windows Media Foundation 探针/生产缺少显式硬件参数的问题。方案覆盖阶段计时、硬件优先与回退、原子内存/槽位准入、短探针与封面/长转码分类、probe 复用、进程与临时文件回收及正式混合媒体基准。与导入算法加速分开归因，未改变产品代码或人工验收状态；无本轮性能改善或平台通过结论。见[实施方案](implementation/2026-10-20-thumbnail-proxy-acceleration-plan.md)与[核查记录](research/2026-10-20-thumbnail-proxy-concurrency-audit.md)。

- **2026-10-20 导入加速第一阶段验证中（`Serpent-8h9qg.1`）**：名称索引与阶段目录缓存、当前版本内容查重、序列算法已落盘；已追加 v59 additive 指纹索引迁移，其他开发不得复用该版本号。完整资源库可用性 234 项通过 / 1 跳过，正式 20k 混合媒体 Worker 性能 3 项通过；独立审查两项 P2 已修，真实 Electron 冲突、序列和完整退出重启解码通过。最终 `verify:mainline` 的 lint/typecheck/extension 与资源库门禁通过，但全仓 `npm test` 显示三项失败后超过 5 分钟无进展而被中断，完整错误和根因未知；之后门禁未执行，不能写全仓通过。原生桌面 Computer Use 和人工验收仍未完成。复制哈希融合和事务子批另列后续阶段。见[方案](implementation/2026-10-19-import-acceleration-plan.md)、[QA](qa/2026-10-19-import-acceleration.md)与[开发记录](development/2026-10-19-import-acceleration-development-log.md)。

- **2026-10-18 资产拖入回收站已获用户确认（`Serpent-tm8sy`）**：修复 Electron Windows/Linux 原生源仅允许 copy/link，而回收站强制 move 的操作冲突；传输操作按 `effectAllowed` 协商，Worker 仍执行真正的移动/回收站业务。并保留对可信 drop 的任务级延后清理，避免 React 处理前丢失内部拖拽身份。用户手动确认当前单资产路径恢复，`DND-002` 标明这一验收范围；批量及其他平台没有独立人工证据。定向 70 项与类型检查通过；此前全量门禁未通过和测试清理策略阻断仍保留，不能写为全仓绿。详见[开发日志](development/2026-10-18-trash-drag-regression-development-log.md)。

- **2026-10-17 侧栏行状态高亮统一（`Serpent-117997`）**：用户反馈侧栏里悬停、Ctrl/⌘ 选中的行高亮比「当前浏览文件夹」窄一条，一个文件夹既被选中又在浏览时看不出选中，且选中态不要描边。根因是当前浏览范围画在行容器 `.nav-tree-row`（含展开箭头列），悬停/多选/拖放目标画在内层按钮 `.nav-row`（被箭头列 + `depth*14` 缩进往右推）；islands 里 `.nav-row.is-active` 的底色与按钮上的 `box-shadow: none` 权重更高，又把多选态的 accent 轻染盖掉。现四种状态全部画在 `.nav-tree-row`，内层按钮在所有状态下都不再自绘底色；选中态按用户要求去掉描边只留背景色（`.navigation-pane` 上的 `--nav-selected-wash`，classic 与 islands 共用）；选中态规则排在当前浏览之后，重叠时保留选中态。文件夹与合集共用同一个 `NavRow`，规则对两者同时生效，合集嵌套拖拽的 `is-drop-target` 亦同。新增 `tests/unit/sidebar-nav-row-state-surface.test.ts`（6/6 本机通过），`tests/e2e/folder-batch-actions.test.ts` 增计算样式与几何断言（选中无 `box-shadow`、悬停落行容器），清单 `NAV-SELECT-001` 待人类验收。**Electron E2E 未执行**：本机 Electron 起不来（所有子进程 `0x80000003`、主进程 `FATAL: GPU process isn't usable`，缓存原包与计划任务复现相同）；`better-sqlite3` 与 `sqlite-vec` 在 Electron 43（ABI 148）下可正常 `require`，已排除 native ABI。packaged、Windows、Computer Use 未执行。

- **2026-10-15 语义本机运行时进程回收（`Serpent-e91544`）**：本机 llama-server 由独立 owner 管理，Main 强杀或正常退出后清理运行时与其后代；启动中切模型/关闭会取消并等待回收。POSIX 用每实例进程组，Windows 静态方案用 guardian 自身先加入 `KILL_ON_JOB_CLOSE` Job Object，再启动自动继承 Job 的 runtime。定向 fixture/单测、Electron Main 进程集成与类型检查见[开发日志](development/2026-10-15-semantic-runtime-process-ownership-development-log.md)。2026-10-15 用户验收通过，工单已关闭；完整 Serpent 资源库路径、Windows、packaged 的独立自动化证据仍未补齐。
- **2026-10-15 登录启动与更新交接**：设置 → 常规提供「登录时启动」。偏好写入应用数据；已安装的 macOS / Windows 应用通过 Electron `setLoginItemSettings` 注册登录项。Windows 注册时清空登录项参数。Linux 不提供该项。先前误加的「静默启动」已从界面和偏好中移除；旧文件里的对应字段读取时忽略。更新安装器一旦打开，磁盘镜像和 Windows 安装程序会保留到安装程序自己结束。退出期间第二实例、程序坞激活、聚焦和新建窗口都不会再把界面显示出来，并先关闭本机回环服务。真实安装包更新旅程未执行。清单 `STARTUP-LOGIN-001`、`UPDATE-HANDOFF-001`。
- **2026-10-13 导入冲突与文件夹封面验收**：`39ec904b` 引起的外部原生拖放绕过同名/重复冲突提示已由用户复验通过（`IMPORT-007`、`IMPORT-008`、`IMPORT-DROP-001`）。文件夹菜单仅在有自定义封面时显示「恢复默认封面」；恢复后立即隐藏。封面只出现在卡片/检查器封面区域，侧栏和面包屑保留文件夹图标；用户确认通过 `FOLDER-COVER-001`。封面专项单测 9/9、隔离 Electron E2E 1/1、类型检查通过；图标区调整后未重跑测试，packaged 与 Windows 未执行。
- **2026-10-13 语义输入能力与「找相似」菜单对齐（`Serpent-424d7b`）**：设置页提示自然语言模糊搜索和找相似会增加资源库准备时间与内存占用。菜单和 Worker 现按编码器实际输入判断，无法直接编码且没有图片预览的资产不显示入口；MP4 的 ready poster 状态漏传问题已修复，视频封面按图片输入。类型检查、定向 77 项测试、资源库可用性 9 文件 / 233 项测试和语义生命周期 Electron E2E 通过。MP4 真实 provider 编码尚无 E2E 证据，Computer Use、packaged/Windows 未验证；找相似结果 UI 样式未改，待用户后续反馈。详见[开发日志](development/2026-10-13-semantic-sqlite-index.md)、[QA](qa/2026-10-13-semantic-sqlite-index.md)和清单 `EMBED-SIMILAR-001`。
- **2026-10-13 向量编码失败处理**：找相似现在根据 Worker 持久任务状态区分准备中与失败；编码失败会停止轮询并显示提示，后台任务在索引完成但仍有失败项时保留摘要。未来任务分别记录准备、provider 和向量存储阶段，过期失败任务可重新领取。历史 121 条失败的旧类别无法还原到具体阶段，未宣称已查明；定向自动化 39 项、隔离 Electron E2E 1/1 和资源库可用性 9 文件 / 233 项通过。新增待人类验收 `EMBED-INDEX-FAILURE-001`。见[开发日志](development/2026-10-13-semantic-sqlite-index.md)与[QA](qa/2026-10-13-semantic-sqlite-index.md)。

- **2026-10-13 正式语义索引实现已落地，整体验收受阻（Serpent-424d7b）**：Worker 资源库独立 SQLite/Float32 BLOB、sqlite-vec 检索、旧 JSON 迁移与恢复路径已实现；完整 Electron 退出/重启语义搜索 E2E 通过。受控 10k/768D 和 4096D Worker 检索分别为 96ms 与 147ms 首次查询，不含 embedding/IPC/UI，不能代表端到端 500ms。核心资源库可用性、typecheck、extension verify 通过，但完整单测、107 项 E2E 和 20k 性能套件有失败；独立最终审查、Computer Use、packaged/Windows 未验证。工单保持开放，见[QA](qa/2026-10-13-semantic-sqlite-index.md)与[方案](implementation/2026-10-13-semantic-index-sqlite-plan.md)。

- **2026-09-25 macOS 临时签名**：`osxSign.identity: '-'` 会去钥匙串找名为 `-` 的证书，失败后被 packager 的 `continueOnError` 吞掉，已发布的包只有链接器签名、没有 `_CodeSignature`，隔离后被说成「已损坏」。现关闭身份校验，并在打包校验里要求 `codesign --verify --strict` 通过。ffmpeg、ffprobe、oiiotool 不重复签名，避免改写被锁定的文件字节。临时签名彼此 Team ID 不同，默认加固运行时会在启动时拒绝加载 Electron Framework，系统提示「因为出现问题而无法打开」；授权里已允许加载同包框架。临时签名不消除「无法验证开发者」。0.2.8 的 macOS 安装镜像和便携包已换成这份签名。清单 `MAC-SIGN-001` 用户已确认能进入主界面；隔离后的系统对话框仍未点验。

- **2026-09-25 库内拖拽误显示导入提示**：把当前文件夹里的文件拖走时，系统拖放只带 Files，画布把它当成外部导入。现改为手势真正结束后才收起蓝框，并预热整页、按下时再补预热。清单 `DND-IMPORT-001` 用户已确认通过。WebP 拖拽图标不做转换，系统读不了时仍用应用图标。

- **2026-09-25 文件夹检查器**：浏览某个文件夹且没有选中项时，右侧显示这个文件夹的封面、名称、路径、资产数、子文件夹数和已索引大小；选中画布上的文件夹卡片则改看选中项。合集、标签、搜索、回收站和资源库根目录仍显示资源库摘要。清单 `FOLDER-INSPECT-001` 待人点验。

- **2026-09-25 EXIF 宽高 0 被当成尺寸**：部分 JPEG 的 EXIF 是 0×0 占位，帧头才是真实尺寸。提取把 0 写成就绪元数据并盖掉帧头，浏览布局把 0 送进协议后主进程关掉 Worker。现已忽略非正尺寸、改用帧头，并让已写成 0 的记录重新提取。清单 `BROWSE-LAYOUT-001` 待人点验。

- **2026-09-17 导入遮罩卡住（GitHub #45 / `Serpent-d8ac96`）**：全屏「正在导入」改为跟 Renderer 的导入 RPC 走，不再由滞后进度事件重新打开。链接导入在目录提交后立即返回，源文件头探测改走浏览可见窗口。不可取消遮罩可用 Esc/隐藏收起。清单 `IMPORT-UI-008` 待人点验。见[开发日志](development/2026-09-17-import-overlay-stuck-after-complete-development-log.md)。

- **2026-09-18 撤回 `.blend` 支持（`Serpent-60ff4e`）**：无可靠公开网格解析器覆盖 Blender 3–4.x；不捆绑 Blender（体积与 GPL 相对 MIT）。`.blend` 从 `MODEL_EXTENSIONS` 移除，按 `other` 入库。清单 `FMT-BLEND-001` / `FMT-BLEND-002` 已撤回。见[调研](research/2026-09-18-blend-preview-without-blender.md)与[撤回日志](development/2026-09-18-blend-support-withdrawn-development-log.md)。

- **2026-09-17 `.blend` 内嵌预览与可旋转查看（`Serpent-60ff4e`）**：已撤回，见上条。

- **2026-09-17 换本地库路径后同步误删（`Serpent-9e2a34`）**：用户反馈换了本地库路径后再同步，大量已同步照片进回收站，云端有文件也拉不下来。根因是快照跳过缺文件资产，规划器当成用户删除并写墓碑。已改为缺文件从云端拉回、禁止写墓碑；**只有 Serpent 内回收站/永久删除才传播删除**（产品确认，写入同步规格 §6.6）。清单 `SYNC-MISSING-001` 待人在真实 WebDAV 库点验。见[开发日志](development/2026-09-17-sync-missing-local-files-development-log.md)。

- **2026-09-17 卡片标题区按实际行数计高**：用户报告开启字段显示后，本来就没有分辨率的资产仍多留一行空白、把卡片撑高。标题区改为逐资产计算行数：瀑布流每张卡按自己渲染的行数计高，平铺按**本行**所需最大高度统一，整行都没有分辨率时该行变矮；判定与卡片渲染复用同一条 `shouldShowGridDimensions`。同日用户澄清分辨率只属于图像 / 视频 / GIF 这类像素媒体，**3D 模型不再显示**「宽 × 高」：共享谓词 `mediaTypeHasPixelResolution` 同时作用于卡片（`shouldShowGridDimensions`）、Inspector 顶部信息行与「分辨率」筛选（`long_edge` 分支按扩展名门禁，正向不含模型、反向保留）。工单 `Serpent-b1b0f2`（2026-09-17 **用户验收通过**后关闭），清单 `CARD-META-001` 人类验收通过。分辨率开关本身 `Serpent-eb8dc2` 同日**用户验收通过**并关闭，清单 `CANVAS-039` 人类验收通过。用户同时确认两点保留：反向排除分辨率档位时模型仍出现；「按长边排序」不排除模型。typecheck 与改动文件 ESLint 通过、`test:unit` 478 文件通过 / 2 失败（既有 macOS 用例 + 并发偶发，与本改动无关）、`test:worker` 中 catalog-read 9 passed 且 search 的 long_edge 真实 SQLite 用例通过、真实 Electron `browsing-preferences` 4 passed；packaged / Windows / Computer Use 未执行。见[开发日志](development/2026-09-17-asset-card-caption-band-development-log.md)。

- **2026-09-16 文件夹/合集外观**：第一批已落地。用户确认 APPEAR-001 / APPEAR-002 / APPEAR-003 通过。规格见[外观](implementation/2026-09-16-folder-collection-appearance.md)。工单 `Serpent-df3049`。同步外观另开 P0 `Serpent-d94310`。
- **2026-09-17 链接文件夹展开与排序**：用户确认 `LINKED-TREE-001`、`LINKED-SORT-001` 通过。同层普通文件夹、链接根、虚拟子目录共用名称/数量/时间比较器。见[记录](development/2026-09-16-library-root-linked-tree-expand-development-log.md)。

- **2026-09-16 链接导入「处理中」与浏览争用**：链接文件夹登记阶段不再显示「复制中」。导入命令是独占 mutation，约 8 万行在同一事务登记，期间浏览排队。导入结束后不再为 50 条缩略图场景列出整棵链接树，也不再无界入队整库缩略图任务。见[记录](development/2026-09-16-linked-import-browse-contention.md)。

- **2026-09-16 PERF2 任务摘要 O(1) 与列表分页**：`Serpent-e97c00` 增加 schema v53 `media_job_status_counts`（jobs 触发器在同一事务维护六个状态计数），独立 `media.job-summary` 供面板关闭时的兜底轮询，`media.list-jobs` 改为 created_at/job_id 游标分页。任务面板「加载更多」不丢已加载行。定向单测 168 passed、Worker 摘要/checksum 5 passed、`npm run test:library-availability` 9 files / 222 passed / 1 skipped、typecheck 与定向 ESLint 通过。工单仍打开；忽略规则批量修正、面板 E2E、2000 事件现场回放与 9k 混合队列未完成。见[开发记录](development/2026-09-16-media-job-summary-pagination-development-log.md)。
- **2026-09-16 PERF2 队列收敛增量**：`Serpent-1de919` 的 claim-prune 现在按当前 revision、artifact 用途与 generator family 判定，不再把旧生成器产物误认为满足当前任务；启动对账发现缺失主预览后，只针对本批 asset IDs 补入任务；普通长队列在每个 bounded wave 边界优先让出给 exact scope，可见波次抢占时回放未完成批次；`Serpent-e97c00` 的手动 pause/resume/cancel/retry 在真实改变任务后立即失效摘要缓存。真实 Worker 调度回归 1 passed，完整 `thumbnails.test.ts` 77/77、`npm run test:library-availability` 9 files / 216 passed / 1 skipped、typecheck 与定向 ESLint 通过。两工单仍打开；O(1) 事件增量、分页、20k 队列吞吐 A/B、真实 9k 混合队列与面板 E2E 未完成。本增量无性能 A/B 结论。见[claim-prune 记录](development/2026-09-16-ready-artifact-queue-prune-development-log.md)、[缺失预览记录](development/2026-09-16-missing-artifact-requeue-development-log.md)及[任务状态回执记录](development/2026-09-16-media-job-control-summary-refresh-development-log.md)。
- **2026-09-16 RAW metadata admission 游标与可索引分类**：`Serpent-288cd9` 新增 v51 持久化每库 token、`asset_id` keyset cursor 与 exhausted 状态；v54 增加 `assets.normalized_extension` 及部分索引，RAW 候选改为 equality/IN，不再每轮 `LIKE` 扫路径。raw admission 5 passed、checksum 含 v54、`npm run test:library-availability` 9 files / 224 passed / 1 skipped。dual time budget、真实 20k A/B、完整 UtilityProcess 重启和 packaged/Windows 未验证；工单仍 `in_progress`。见[RAW 游标开发记录](development/2026-09-16-raw-metadata-cursor-development-log.md)。

- **2026-09-15 合集拖放（`Serpent-01cff7`）**：用户确认 `DND-COLLECTION-ROOT-001` 通过。拖到另一合集行改为嵌套成子合集，不再做同层重排；同层顺序仍用合集排序控件。清单 `DND-COLLECTION-NEST-001` 待复验。合集嵌套行高亮已与文件夹 `is-drop-target` 对齐。

- **2026-09-15 递归文件夹卡片（`Serpent-4e9caa`）**：用户确认 `FOLDER-CARDS-001` 通过。开关从设置 → 常规挪到设置 → 浏览。

- **2026-09-15 导入停止/取消（`Serpent-409cff`）**：用户验收 `IMPORT-UI-007` 不通过——复制导入时取消当时没有效果，导入结束后堆出大量停止/取消提示。根因是 `cancelLibraryImport` 排在导入同一把 Renderer 写入 FIFO 后面。已改为取消抢占发出、checkpoint 使用 `setTimeout(0)`、Worker 消息 fire-and-forget，并且第一次点击只出一条提示、按钮随即不可用。清单待复验。

- **2026-09-15 合集根级操作与侧栏排序（`Serpent-01cff7`）**：合集新增入口固定在资源库根级；合集栏空白区复用文件夹根级拖放语义，把嵌套合集移回根级；文件夹与合集共用侧栏排序比较器、控件和偏好编解码，合集使用独立偏好键，字段为名称和资产数量（不提供创建时间）。定向单测 49 passed、Worker 67 passed、类型检查、改动文件 ESLint 和资源库可用性门禁（9 files / 214 passed / 1 skipped）已通过；合集根级定向 Electron 用例 1 passed。完整合集回归文件为 3 passed / 1 failed，失败是超出本范围的既有文件夹磁盘路径断言；Computer Use、packaged、Windows 和人类验收未执行。见[开发日志](development/2026-09-15-collection-root-and-sort-development-log.md)与清单 `COLLECTION-ROOT-001` / `DND-COLLECTION-ROOT-001` / `COLLECTION-SORT-001` / `DND-COLLECTION-NEST-001`。

- **2026-09-14 同 ID 开库提示（`Serpent-79b839`）**：已打开一份库后再打开同一 `library_id` 的另一条路径（网络位置的不同到达方式，或复制出的副本），不再报 `LIBRARY_CORRUPT`、不走备份抢救、不从最近列表删除。Worker 抛 `LIBRARY_ALREADY_OPEN`；界面标题为「资源库已打开」。取消留在当前库；确认打开刚选择的路径。同一规范化路径再打开仍静默复用。**用户 2026-09-14 验收通过**，清单 `LIB-OPEN-001`。packaged 未验证。见[开发日志](development/2026-09-14-same-library-id-open-prompt-development-log.md)。

- **2026-09-14 切文件夹假死第二轮（`Serpent-52eed4`）**：用户确认切文件夹**卡顿仍在，但不再阻碍操作**。已交付：侧栏选中即时更新、导航挡板不吞点击、浏览会话先返回有界首屏；路径查询/状态轮询让出 interactive 槽，协议读 2 路并发门。内容切换变快仍属 PERF2（`Serpent-e9a66b`），本单保持 open。见[开发日志](development/2026-09-14-network-library-interactive-starvation-development-log.md)。清单 `NAS-NAV-001`。

- **2026-09-14 网络库浏览卡死（`Serpent-52eed4`，当前 `dev`）**：安装包打开 UNC 网络库时，源路径解析、1 秒状态轮询和 AI 测连占着唯一的 `interactive-control` 槽，切文件夹与点击像被卡住；主进程并发 `open` 网络文件还会打满 libuv 线程池。已把路径查询和轮询改到 background，浏览会话保留 interactive，并给协议读加 2 路并发门。调度器 interactive 互斥未改（避免回归切库饿死）。见[开发日志](development/2026-09-14-network-library-interactive-starvation-development-log.md)。不关闭 `Serpent-3kfe` / `Serpent-e9a66b`。packaged/真实网络库待用户复验。

- **2026-09-13 PERF2-01 协议与基线**：`codex/performance-20260913` 上落地 `consumerId` / `catalogSequence` / `minCatalogSequence` / 有界 `mutationReceipt` 与 persist 计时入口。同步自旋 barrier 证明已开始的 mutation 不能被 browse 抢占。20k 合集 SQL persist 与一次真实 SMB 空库 persist 已记入[开发日志](development/2026-09-13-perf2-01-catalog-protocol-development-log.md)；UI 首屏、解码分母、packaged 未执行。不关闭 `Serpent-3kfe` / `Serpent-sa65`。

- **2026-09-13 交互性能设计与拆分**：针对文件夹切换、NAS、资源加载和新建文件夹反馈慢，形成[第二阶段顶层设计](implementation/2026-09-13-interactive-performance-design.md)与[执行安排](development/2026-09-13-interactive-performance-execution.md)。采用受控只读执行隔离、有界首屏、NAS版本化快照、提交后局部投影及定向刷新。PERF2-01 协议已开始实施；产品能力验收仍未执行；不替代历史用户工单关闭证据。

> 更新时间：2026-09-14
> 事实来源：`docs/internal/implementation/mvp-roadmap.md` 与各切片开发/审查/QA 文档

- **2026-09-13 工作区标签页收尾二（Serpent-3ad7ed）**：按用户反馈补齐六项——标签可拖动实时换位（顺序持久化）、只剩一个标签时不出现关闭入口（× 与右键菜单项同步隐藏）、文件夹标签 hover 显示**库内路径**（普通文件夹为 Assets 之下的相对路径，链接文件夹为磁盘路径，只用 Renderer 已有的 `folder.relativePath` / `linkedFolder.absoluteRootPath`，未新增路径能力）、标签条按标签数动态收窄（220px 逐级降到 132px）、右键「关闭其他标签页」补 close 图标、以及**重启恢复标签页**：按资源库存 `serpent.workspace-tabs.v1.<libraryId>`（位置与顺序，不含前进/后退分支），启动恢复先于浏览范围恢复，使上次浏览位置落回关闭时活动的那个标签；关库/换库的拆除不写会话。见[开发日志](development/2026-09-13-workspace-tabs-followups-development-log.md)。**用户当天复验：1/3/4/5 通过**；2 与 6 要求改并已改——拖动成功换位后松手不再播「飞影飞回原位」动画（实时重排让被拖标签停在光标下，原先对它自身的 `dragover` 不 `preventDefault`，Chromium 按未接受的投放处理；改为整条标签栏都接受投放，只在拖出栏外时拒收），标签最长宽度从 220px 收到「刚好放下 8 个汉字」的 `calc(8em + 82px)`（约 182px，用 `em` 以跟随界面字号设置，不会因放大字号而截断）。隔离 Electron E2E 两个用例 **2 passed（32.3 秒）**；早前几轮的 120s 超时是开发机当时负载所致（`load average ≈ 5.6`），同一份代码负载回落后 32 秒跑完，既有 flaky 断言仍记在 `Serpent-75a2df`。清单 TABS-005~009 待用户复验。另顺带修正该 E2E 里写死 Windows 文案的「在文件浏览器中打开」断言（macOS 上为「在 Finder 中打开」），并把用例 `finally` 里无超时的退出等待换成有界 helper。全量单测中 `import-source-failure.test.ts` 在 macOS 上失败（`path.basename` 平台相关），已开 `Serpent-ee725a`。

- **2026-09-13 开发者文档属于 `main`**：`docs/developer/` 是公开贡献者指南（本地搭建、如何参与），不是 `docs/internal/` 的切片记录。发布合流不得再剥离该目录；历史上 `0b55d64a` 从 main 删除属于分类错误。README 相对链接依赖 `main` 上保留这些文件。

- **2026-09-12/13 工作区标签页（Serpent-738426）**：用户确认的文件夹式页签 UI 已保留；业务导航按标签隔离历史、搜索、选择与精确视口，缓存首帧先恢复目标视口，切换时保留已提交画面避免白闪。typecheck、21 项定向单测、改动文件 ESLint、隔离 Electron E2E 通过，Luna High 复审通过缓存首帧与历史回放两项修复。Serpent-bb3ce7 和 Serpent-83d71f 已关闭；冷标签取消恢复可能误缓存旧画布的 P2 Serpent-d2bbe3 阻塞父工单，TABS-001–004 待人类验收。见[导航算法](implementation/2026-09-12-workspace-tab-navigation-algorithm.md)、[开发日志](development/2026-09-12-workspace-tabs-development-log.md)和[QA](qa/2026-09-12-workspace-tabs-qa.md)。

- **2026-09-12 同步搬家留下空目录**：A 移动/重命名已同步文件夹或文件后，B 能同步到新位置，但侧栏仍留着旧的空目录。根因是 `applySyncRelocate` 只搬资产、用文件布局建目标文件夹，不删除已空的源 `managed_folders`。已在回放后按空目录规则剪枝。工单 `Serpent-546f1a`，清单 `SYNC-FOLDER-EMPTY-001`。侧栏点击/拖到空白处回根只记 `Serpent-e71051` / `Serpent-fa76a7`，本轮不实现。
- **2026-09-12 文件夹面板空白处右键 = 根目录右键**：「文件夹」栏空白区域（缩进槽 / 空状态）**与「资源库根目录」那一行**共用同一个**库根菜单**（`NAV-FOLDER-ROOT-002` / `Serpent-a6c516`）：菜单首行显示「根目录」，条目为在文件浏览器中打开、新建文件夹（根级文案）、导入链接文件夹、粘贴、复制文件夹路径；重命名 / 克隆 / 移入回收站 / 删除 / 从资源库移除不出现，插件文件夹命令也不出现。根目录用共享 sentinel `serpent:library-root` 跨 Renderer→Main→Worker 传递，`folder.get-path` 解析为库的 `Assets` 目录（路径不回 Renderer）。见 [开发日志](development/2026-09-12-nested-linked-folders-development-log.md) §6。E2E `nav-pane-background` 3 passed，待人验。

- **2026-09-12 链接文件夹可挂在普通文件夹下**：文件夹右键新增「导入链接文件夹」（仅 managed 文件夹可见），把磁盘目录链接为该文件夹的子级（`Serpent-316493` / `LINKED-FOLDER-NEST-001`）。schema v49 只增一列 `linked_folders.parent_folder_id`（不加外键，回收站删父行时不静默清掉嵌套）；父级不可见（回收站 / 已删盘）时链接临时回落显示在库根，父级恢复后自动回到父级下。拒绝规则：目标在本库内 / 已是链接根 / 在已链接根内部，都有专门 reason 与中英文案。不做链接套链接。见 [开发日志](development/2026-09-12-nested-linked-folders-development-log.md)。worker 37 passed、真实 Electron E2E `linked-folders` 4 passed，待人验。

- **2026-09-12 文件夹创建层级收口**：侧栏「+」与「链接」按钮改为**始终在资源库根目录**创建（`Serpent-186547` / `FOLDER-CREATE-001`），不再跟随当前选中文件夹；子级创建统一由右键承担（普通子文件夹已有，链接子级见 `Serpent-316493`）。见 [开发日志](development/2026-09-12-folder-create-at-root-development-log.md)。E2E `nav-pane-background` 2 passed，待人验。

- **2026-09-12 拖放无变化不再提示**：按用户反馈清扫冗余提示（`Serpent-374266` / `TOAST-006`）——文件夹拖到自身 / 当前父级 / 自己的子文件夹，资产拖到当前所在文件夹，以及资产拖到已经是成员的合集，都不再出现任何 toast，无效目标也不再显示可放置高亮（dragover 不接收这次 drop）；合集投放改为先查成员关系，只报告**实际新增**数，无新增则不调用也不提示。删除 4 个已无用的 i18n 键。保留「没有符合条件的资产」（已删除/缺失/链接目录）这类说明性提示。见 [开发日志](development/2026-09-12-dnd-noop-notices-development-log.md)。packaged/Windows 与资产两条真机旅程未执行，待人验。

- **2026-09-12 文件夹栏空白区域**：「文件夹」栏行左侧的**缩进槽**成为真目标——点击回到资源库根目录（`Serpent-6e3b10` / `NAV-FOLDER-ROOT-001`），拖放管理的文件夹到空白处移动到根目录（`Serpent-b29bc4` / `DND-FOLDER-ROOT-001`，复用 `resolveFolderOntoFolderDrop(targetFolderId: null)` 与 `moveFolders`）。作用域按用户标注截图收敛：合集 / 智能合集区域与面板其余部分**不**触发；高亮框为 6px 圆角（`--ui-radius-surface`，与文件夹行一致）；按用户要求不额外插入空白条，文件夹栏间距保持原样。三次返工：首版只认容器自身（点击被合集标题与「尚无合集」空状态吞掉）→ 二版扩到整块面板（越界）→ 三版收敛到 `.nav-folder-list` 并去掉了多加的 24px 空白条。真实 Electron E2E `tests/e2e/nav-pane-background.test.ts` 已进 `test:e2e` 清单并通过。关联新单：`Serpent-186547`（+ / 链接按钮改为根目录创建）、`Serpent-316493`（右键创建子链接文件夹，语义待定）。见 [开发日志](development/2026-09-12-folder-pane-background-root-development-log.md)。两条均待人验；本机 Node v26 会遮蔽 happy-dom 的 `localStorage`，该测试文件 4 条既有用例需在 Node 24 下复跑。

- **2026-09-12 卡片同步状态**：已绑定 WebDAV 的库在卡片右下角显示等待（蓝环）/正在同步（绿环流动）；冲突为黄底警告三角。已同步不显示。通用设置 → 同步可关。去掉「正在同步 / 已同步」toast。状态从本地 manifest 缓存的路径/大小/sidecar 哈希派生。清单 `SYNC-CARD-001` 人类验收通过。冲突手选「使用本地 / 使用云端」仍未做，工单 `Serpent-871f34` 不关。链接文件夹见 `Serpent-19ca6e`。

- **2026-09-12 同步不覆盖链接文件夹**：已绑定库里的链接目录不走交换格式/manifest。只记 P1 `Serpent-19ca6e` / `SYNC-LINKED-001`，未改规划。

- **2026-09-12 双端同时改标签整份 LWW**：AB 同时改同一已同步资产的人手标签时，整份 sidecar 被一方覆盖（此次收敛成 B）。`planMetadataActions` 按 `metadataVersion` / 哈希做整表上传或下载，不做标签并集，也不出 `(conflict-…)` 副本。首期规格如此；文件冲突手选仍是 `Serpent-871f34`。工单 `Serpent-44936d`，清单 `SYNC-META-004`。本轮只记录。

- **2026-09-12 同步标签进库但 Inspector 不刷新**：对端改标签后本机 sqlite 已有 sidecar 写入，F5 只对账磁盘并重拉画布，Inspector 只在选中项变化时 `getAssetMetadata`。已改为库就绪、F5、同步完成都重拉当前选中项元数据；轮询比较 `metadataHash`；报告计入 metadata 动作。工单 `Serpent-2c462e`，清单 `SYNC-META-003`。

- **2026-09-12 同步后文件夹栏不刷新**：对端新建子文件夹（内有资产）后，本机自动同步已写入 `managed_folders`，但回放不发或误发 `client` 的 `asset.changed`，侧栏仍停在旧树。已改为回放发 `source=sync`，Renderer 静默重拉导航，调度器忽略以免死循环。工单 `Serpent-7043e1`，清单 `SYNC-UI-001`。空文件夹仍按文件布局不同步。

- **2026-09-12 本地立即同步**：轮询间隔只查云端；本地 `asset.changed` 默认 5 秒防抖后 `sync.run`，进行中的变更尾随一次。工单 `Serpent-7ddcaf`。同步状态条后续做。

- **2026-09-12 改标签不同步提示**：只改 sidecar 时 `sync.progress` 的 `filesTotal` 一直为 0，toast 被当成空跑。已按动作数起步汇报进度；重命名/删除/合并已用标签发 `asset.changed`。工单 `Serpent-8fa7b3`。清单 `SYNC-META-002`。

- **2026-09-12 WebDAV AI 元数据**：GitHub #39 的 sidecar 原先只同步人手标签/描述/评分/收藏。AI 自动打标写在 `ai_asset_tags` / `ai_content`，对端看不到。已把 AI 层纳入同一 sidecar（不写进人表）。合集成员仍不同步。见 [开发日志](development/2026-09-12-webdav-ai-metadata-sync-development-log.md)，工单 `Serpent-4ffae8`。清单 `SYNC-META-001` 待人按 AI 打标路径再点。

- **2026-09-11 十万级导入（用户日志）**：Windows 0.2.1 便携版、库在网盘同步盘。导入 10 万+ 在 `resolveImport` → `countLogicalAssetUnits` 上 `too many SQL variables`；进度遮罩不消失；取消 `IMPORT_NOT_FOUND`；冲突窗关闭/applying 中断恢复会丢掉已拷文件。五个可靠性工单已实现并完成自动化验证：SQLite 动态 IN 分块、提交后处理隔离、应用中断恢复、24 小时决策 TTL、Renderer 失败/取消收口与复制进度。见设计 [2026-09-11-large-batch-import-reliability.md](implementation/2026-09-11-large-batch-import-reliability.md) 与[开发日志](development/2026-09-11-large-batch-import-reliability-development-log.md)。Epic `Serpent-168624` 仍待真实 10 万级 Eagle 库、Windows/打包环境和人工 UI 验收。

- **2026-09-10 导入冲突连点 / 跳过无法读取的文件**：内容重复窗连点会把已消费的 `resolveImport` 打成一串 `IMPORT_NOT_FOUND`（`Serpent-85e60c`）。批量导入夹杂无法读取的项时整批失败（`Serpent-7d1ba2`）。已加提交锁，并弹出可跳过的「无法导入部分文件」决策窗（勾选文案对齐序列帧 applyToRest）。见 [开发日志](development/2026-09-10-import-skip-failures-and-conflict-submit-development-log.md)。

- **2026-09-10 插件对话框键盘**：从右键菜单打开 Host widget 对话框后，Windows 上输入框可能无法打字（`activeElement` 已是输入框，但 `document.hasFocus()` 为 false）。根因是 `SetFocus` 打在无边框外壳 HWND，键盘进不了 `Chrome_RenderWidgetHostHWND`。已改为只聚焦渲染子窗口，并在窗口已 `isFocused` 时先 blur 再激活（`Serpent-e3fe21`，用户确认可输入）。见 [开发日志](development/2026-09-10-plugin-dialog-keyboard-focus-development-log.md)。

- **2026-09-10 插件 Host 卡顿**：设置里已安装列表、开关、插件设置面板，以及右键菜单里插件项有时明显滞后。未修，工单 `Serpent-a5ddfc`。

- **2026-09-10 GitHub #19 本地插件安装**：Windows 不能在同一原生对话框里同时选文件和文件夹。高级安装拆成「安装 ZIP」与「安装文件夹」两个选择器（`Serpent-1dc3c5`）。见 [开发日志](development/2026-09-10-plugin-local-zip-folder-picker-development-log.md)。

- **2026-09-11 WebDAV 同步后续**：GitHub #31 按产品口径已关闭（MOVE 规划 `Serpent-038ecf`、轮询间隔 `Serpent-8c4920` 已在 HEAD）。#38/#39/#40 与「本地移动不触发自动同步」已在 worker 同步路径落地：用户搬家/改文件夹名发 `asset.changed`；单资产失败不中断会话；远端身份写回保留；人标签/描述走 `metadata/entries` sidecar。后接入设备按交换格式路径导入到托管文件夹（不再只落 basename）。真实 WebDAV worker 门控已在临时远端目录通过；既有用户同步目录未写入。设计 [2026-09-11-webdav-sync-followups.md](implementation/2026-09-11-webdav-sync-followups.md)，epic `Serpent-6e68cf`。冲突徽章仍是 P2 `Serpent-871f34`。人类 UI 验收跟踪 `Serpent-d15d92`；清单 `SYNC-AUTO-MOVE-001` / `SYNC-TRASH-001` / `SYNC-ID-001` / `SYNC-META-001` 仍待人点验。

- **2026-09-06 官方插件社区**：设置 → 插件 → 打开插件社区，从 `Serpent-Plugin-Pool` raw catalog 浏览并安装一方/已认证插件；钉死 Release ZIP + sha256，禁止 zipball；失败用缓存并标未更新。点卡片进入详情：先显示作者/版本/仓库/运行模式/平台与简介，再按应用语言渲染 README（`README.zh-CN.md` / `README.en.md` 回退 `README.md`）。高级安装仍支持本地与 GitHub URL。不预装插件。见 [分发手册](../manual/plugins/distribution-and-updates.md) 与 PLUGIN-051 / PLUGIN-052 / PLUGIN-UI-002。

- **2026-09-06 MediaConverter 插件平台复盘**：无限制媒体插件联调暴露 Host 契约缺口（命令白名单照抄脚本、对话框曾做成 iframe、选中快照字段不全、rename 计划误用导入冲突码、FFmpeg 只给路径、rename 不发画布事件等）。产品纠正：菜单显示/置灰由插件 `when`/`enablement` 实现，不要 Host `accepts`；HTML/iframe 对话框保留给复杂界面。复盘见 [2026-09-06-media-converter-plugin-platform-retrospective.md](development/2026-09-06-media-converter-plugin-platform-retrospective.md)。Epic `Serpent-627bef`。

- **2026-08-29 `Serpent-ebff32` / `Serpent-9c9f97` 0.1.5 阻断**：平铺选中环被行
  `overflow:hidden` 裁成左侧粗条；视频 `extract_metadata` 完成后未把宽高推到画布。
  已改为行不 clip、metadata 就绪即更新卡片几何与分辨率。2026-08-29 用户真机验收通过。
  详见 [开发日志](development/2026-08-29-selection-stroke-and-video-card-dimensions-development-log.md)。

- **2026-08-29 `Serpent-614293` 平铺视口顶部缩略图**：大库 justified 用几何 offset 判定
  `loadImmediately`，但行高未锁、CSS `gap: 14px` 与 caption 自然撑开会让 DOM 高于模型；
  误差从 overscan 累积后，视口顶部被当成跑道外而不挂 URL。瀑布流已锁 body 高度故无此病。
  已锁行高/caption band、CSS gap 改为 0。2026-08-29 用户真机验收通过。详见
  [开发日志](development/2026-08-29-justified-visible-thumbnail-window-development-log.md)。

- **2026-08-27 `Serpent-79b839` 同 ID 开库**：本机已打开 A 时再打开复制到 NAS 的副本，只按 `library_id` 判重并抛 `LIBRARY_CORRUPT` 的路径已改掉。路径不能当身份（盘符挂载 vs 网络路径可能是同一份远端库）。**2026-09-14 已改为 `LIBRARY_ALREADY_OPEN` 提示，用户验收通过。** 关联 `Serpent-f863df` / `Serpent-6c5c65`。

- **2026-08-27 P0 导入 ZIP 后全部卡片损坏（`Serpent-e04fbc` / LIB-ZIP-001）**：从硬盘删除资源库会按 `libraryId` 拦住 `serpent://` 读取；成功删除后未释放。ZIP 导入保留同一 `library_id`，重导入后每张卡 410。删除请求结束后释放 fence。用户 Windows 真机验收通过。详见
  [开发日志](development/2026-08-27-zip-reimport-media-fence-development-log.md)。

- **2026-08-27 `Serpent-342ba9` 外部库解压空间预检**：Eagle/Billfish 归档默认仍解压到系统临时目录；解压前按未压缩体积预检；系统盘不够时改到归档盘或已打开资源库所在盘；成功/失败/取消/启动均主动清理 `serpent-external-library-*`。空间不足返回 `DISK_FULL`。真实大包与故意填满系统盘的旅程未执行。详见
  [开发日志](development/2026-08-27-external-library-staging-disk-space-development-log.md) /
  [调研](research/2026-08-27-external-import-temp-directory.md)。

- **2026-08-24 `Serpent-29125f` 资源库/查看器性能优化**：按基线研究完成开库对账异步
 发现与 generation 取消、关闭顺序、真实 idle-window 避让、visible-window 幂等与异步
  header probe、Main artifact path LRU、查看器单 full-image 解码及可见卡片请求优先级；
  新增 1,200 文件 event-loop starvation 基准和严格真实 20k Electron 解码基准。当前本地
  APFS 夹具连续七轮独立 10/10（P50 110.5/100.0/95.7/109.0/103.1/111.1/90.4ms，P95/Max 350.0/463.5/316.7/420.2/222.6/224.6/395.8ms），
  Worker 对账并发 viewer P95 1.3ms（event-loop lag P95 2.1ms / max 83.0ms）；真实 SMB/NAS、Windows、packaged、Computer Use 与人类验收仍未执行。详见
  [开发日志](development/2026-08-24-resource-library-viewer-performance.md)。

- **2026-08-26 0032 阶段 A 性能架构收口**：Main/Worker 请求信封、lane admission、
  library/interaction generation、旧请求取消和性能 span 已接入；开库对账的文件 hash
  已移出 SQLite transaction，完整 quick_check 与 open backup 改为按 generation 延后维护。10k 混合媒体冷
代理基准最终稳定复测 event-loop P95/max = 1.2/55.7ms，viewer resolve P95 = 0.6ms；重复运行中记录过 165.3/155.5ms 单次尖峰，不能宣称稳定跨平台通过；20k、真实 Windows/NAS、packaged 和 Computer Use 仍未验证。详见
[阶段 A 开发日志](development/2026-08-26-library-performance-architecture-stage-a-development-log.md)。

- **2026-08-26 0032 阶段 B 首个增量**：查看器已接入统一
  `ViewerSessionController`，preview/latest request、代理回退、轮询、PDF Range 与页面渲染
  共享 `libraryId + assetId + revisionId` session fence；revision 变化会清除旧 resolution，关闭时
  先取消 session。Main artifact path 已抽为带 generation fence 的有界 LRU，旧库批次完成不能回写新
  generation，协议读失败只精确失效对应 artifact。macOS 隔离 Electron 的 document/media 定向套件
  6 passed、1 skipped，controller/artifact/source cache 定向 11 passed；真实 NAS/Windows/packaged、
  快速切换人工视觉和 Computer Use 未验证。详见
  [阶段 B 开发日志](development/2026-08-26-library-performance-architecture-stage-b-viewer-development-log.md)。

- **2026-08-26 0032 阶段 D.1 产物策略与准入**：新增纯策略模块统一 artifact role、durable
  job/kind 映射、revision/generator/settings 幂等键和 source-direct 规则；缩略图、视频 metadata、
  palette 入队前过滤，claim 前再核对 revision、忽略/删除、ready 产物和同类在飞任务。原生视频/音频
  playback proxy 仍只在真实播放失败的显式回退中生成，非视觉资产不进入色卡。验证：完整 Worker
  83 files / 1209 passed / 20 skipped，资源库可用性 9 files / 199 passed，document/media Electron
  首次运行出现 1 个 SVG 卡片解码超时，重复 3 次及随后完整重跑为 6 passed / 1 skipped；真实 NAS/SMB、Windows、packaged、20k 夹具与 Computer Use 未验证。详见
  [阶段 D.1 开发日志](development/2026-08-26-library-performance-architecture-stage-d-artifact-policy-development-log.md)。

- **2026-08-26 0032 阶段 D.2 artifact identity 与缓存观测**：schema v44 将 artifact role、
  generator、settings token 和长度前缀 identity 持久化；当前唯一边界从 revision+kind 收紧为
  revision+artifact key。Worker descriptor cache 以 library/asset/revision/kind/generator
  和 change sequence 做局部一致性 fence，生成器升级只失效选中资产的旧 primary artifact；
  Main PreviewCache 增加 hit/miss/store/error/eviction 与字节计数。验证：资源库可用性 9 files /
  201 passed，Worker 83 files / 1213 passed / 20 skipped，D.2 定向 3 files / 75 passed，
  document/media Electron 7 passed / 1 skipped；完整 unit 仍有 4 个既有 macOS/FFmpeg/packaged
  环境失败，真实 20k/NAS/SMB、Windows、packaged 性能、Computer Use 与人类验收未验证。详见
  [阶段 D.2 开发日志](development/2026-08-26-library-performance-architecture-stage-d2-artifact-identity-cache-development-log.md)。

- **2026-08-26 0032 阶段 C.1–C.3 浏览链路**：BrowseSession 稳定快照、窗口摘要/几何块、
  局部计数与导航 summary 已接入；C.2 对 20k 以上布局使用稀疏 masonry/justified 几何、
  128 槽位 block offset 和逻辑滚动锚点，摘要 patch 复用稳定的 geometry/asset ID 身份。
  C.3 的文件夹/合集/回收站导航复用同一 summary session，并在首屏后的 1 秒滚动静默窗口
  hydration；Worker 摘要阶段用窄 COUNT 和 timer checkpoint 避免阻塞分页。当前 HEAD 本地
  APFS 20k 真实 Electron 基准以独立 userData 连续两次 10/10，通过 P50 162.3/156.6ms、
  P95/Max 315.9/308.4ms、长任务 0；但 100k、Windows、NAS/SMB、packaged、真实合集人工
  锚点验收仍未验证，`Serpent-sa65` 不关闭。详见 [C.1 日志](development/2026-08-26-library-performance-architecture-stage-c1-browse-session-development-log.md)、
  [C.2 日志](development/2026-08-26-library-performance-architecture-stage-c2-geometry-development-log.md)、
  [C.3 日志](development/2026-08-26-library-performance-architecture-stage-c3-navigation-summary-development-log.md)。

- **2026-08-27 0032 阶段 D.3 小型源图直出**：JPG/JPEG/PNG/WebP/GIF 在尺寸已知、长边
  ≤2048 px、源文件 ≤2 MiB 且解码像素 ≤2,000,000 时直接使用受 revision 鉴权的 source
  通道，跳过 primary thumbnail；大图、复杂格式和视频仍走 artifact。卡片、BrowseLayout、
  hover、Inspector 与查看器已统一 `previewKind/previewRevisionId`；source-direct 图像的
  色卡改为独立的 bounded 64×64 secondary path，不重新把 thumbnail 当作首帧门禁；序列帧
  也按 artifact 优先、revision-pinned source-direct 回退处理，并排除缺失/删除帧。验证：
  Worker 定向新增 1.5 MiB 边界为 2 files / 72 tests passed；完整 Worker 86 files /
  1,252 passed / 22 skipped，fixture 回归 5 files / 99 passed / 1 skipped，
  library-availability 9 files / 207 tests passed，`npm run lint` 与 `npm run typecheck` 通过。
  选择性真实 Electron 回归 10 passed / 1 skipped / 1 failed；失败是视频海报首个 350 ms
  采样点偶发单图未解码，随后同一用例独立重复 10/10 passed，不能把整组回归写成全绿。
  当前 HEAD 本地 20k 基准独立两次 10/10（P50 162.3/156.6ms、P95/Max 315.9/308.4ms、
  长任务 0），该旧证据因 benchmark 漏计未挂载 `<img>` 的可见图片卡片而撤回，不再作为门禁通过依据；
  2 MiB 新鲜严格基准 3/10，不能宣称 500 ms 门禁通过。
  详见 [阶段 D.3 开发日志](development/2026-08-26-library-performance-architecture-stage-d3-source-direct-development-log.md)。

- **2026-08-27 0032 阶段 D.4 RAW 内嵌预览**：卡片缩略图对 TIFF/IFD 形态的 RAW 先做有界结构扫描，
  精确读取并复用内嵌 JPEG；读取上限 8 MiB、解码像素上限 16 MP，格式不明确或超限才回退 OIIO。
  RAW 卡片路径不再先启动无效的 OIIO `--info` 色彩空间探测；本轮进一步把 EXIF/IPTC/XMP
  解析移到独立低优先级 `extract_metadata` job，队列卡片不会等待 Inspector 元数据；查看器
  仍保留完整 RAW 解码路径。
  验证：RAW helper 5/5；定向组合回归 4 files / 144 passed；资源库可用性 9 files / 207 passed；
  完整 Worker 86 files / 1,257 passed / 22 skipped；`npm run test` 记录 484 passed / 15 skipped，
  另有 4 个既有环境失败，不能记作全绿；真实 Electron `all-images` 基准 10/10（live 19,965，
  全部图片 p50/p95/max 159.7/228.1/228.1ms，首波 p50/p95/max 159.1/199.6/199.6ms，最终完成 10/10）。
  真实 RAW 矩阵因未配置样本跳过；packaged/Windows/NAS/SMB/Computer Use 尚未执行。详见
  [阶段 D.4 开发日志](development/2026-08-26-library-performance-architecture-stage-d4-raw-embedded-thumbnail-development-log.md)。

- **2026-08-27 0032 阶段 D.5 外部库缩略图归一化**：Eagle/Billfish 导入仍先原样复制并立即
  提供 ready 预览；每个外部预览（包括看似已经 ≤512、≤256 KiB 的副本）都进入专用低优先级
  job，后台先逐页实际解码验证，超出 512 边长或 256 KiB 的才以 Sharp 有界重编码；输出为
  不透明 JPEG/透明 WebP，视频 poster 也走同一替换事务。损坏/失败、取消、资源耗尽、lease
  丢失或 revision 竞争时旧 artifact 保持 ready，归一化 marker 在重试和启动恢复中不丢失；
  存量库 backfill 默认最多 256，visible wave 明确不抢占。验证：定向 6 files / 47 passed（含
  截断、129 页动画、资源耗尽、lease/revision 竞争和重开恢复）；3 轮 × 64 合成混合预览均
  64/64，导入 P50/P95/Max 232.1/285.7/285.7ms，归一化波次 973.5/980.4/980.4ms（P95
  15.3ms/asset），单 job P50/P95/Max 18.9/21.9/24.5ms，峰值/累计 RSS 增量 21.7/79.7MiB，
  导入/归一化 Worker event-loop lag 266.4/1.8ms；可见波 0 个归一化任务，候选缩减 98.05%。
  另有 32MP 单页压力档位 8/8 成功，单 job P50/P95/Max 17.5/21.9/21.9ms，峰值/累计 RSS
  6.6/13.4MiB。完整 Worker 串行 86 files passed / 14 skipped，1,269 passed /
  22 skipped；资源库可用性 9 files / 207 passed；完整 `npm run test` 仍有 4 个既有环境失败，
  不能记作全绿。真实 Eagle 用户库、20k 外部缩略图分组、NAS/SMB、Windows、packaged 尚未
  验证；Luna High 最终复核未发现 P0/P1，独立进程崩溃恢复、真实平台/大库基准仍按未验证处理，
  `Serpent-688714` 保持 open。详见
  [阶段 D.5 开发日志](development/2026-08-26-library-performance-architecture-stage-d5-imported-thumbnail-normalization-development-log.md)。

- **2026-08-26 性能基准口径更正**：旧版 20k 两次 10/10 只统计已经挂载 `<img>` 的图片卡片，
  会漏掉仍是 `data-media-type="image"` 但尚未挂载图片元素的可见卡片，不能证明“全部可见图片 500ms 内解码”。
  修正后的默认严格模式在同一 20k APFS 库一次跳转为 0/1（观察 5000.9ms 仍有 13 张未解码）；
  明确标记的 first-wave 渐进模式十次跳转为 9/10，P50 167.1ms、P95/Max 555.9ms，只有 4/10
  在观察窗口内完成全部图片。首批一次 439.7ms 不能代表稳定通过。`Serpent-sa65`、`Serpent-90ff52`、
  `Serpent-3kfe` 等相关工单继续保持未关闭，详见阶段 C.2/D.3 日志与 `PERF-003`。

- **2026-08-26 0032 阶段 D.6 可见媒体队列稳定化**：远距离可见窗口按重叠率抢占旧波次，
  viewport-only 波不再触发全局补队列/尺寸回填，连续媒体 claim 之间让出 Worker event loop；
  Renderer 只上报实际与视口相交的卡片，避免 overscan 占用首屏高优先级波次；可见波次按最新
  asset scope 动态收窄，已知 ≤32MiB/≤16MP 普通图像使用有界交互 Sharp 槽位，TIFF 按有界
  IFD/源大小在 Sharp 与 OIIO 间分流；`filterIgnoredAssetIds` 使用每 500 个 ID 一次的批量
  SQL；被抢占的 Sharp 任务清理临时输出并保留 queued，不再伪造失败 artifact。Sharp/OIIO/FFmpeg
  解码路径进一步共用每个 Library Worker 384 MiB 估算 native 内存准入，已知超大 OIIO 输入在
  spawn 前拒绝，关键尺寸探针改为异步。同时修复了派生 artifact 写入触发 Main artifact-path
  cache generation、导致已生成缩略图被 stale 协议错误遮蔽的竞态。当前严格真实 Electron
  `all-images` 基准使用本地 APFS 夹具（目录名 20k，SQLite 实际 live 19,965）和 10 个随机跳转：
  取消清理修正前的当前源码冷跑曾为 6/10；加入取消等待器竞态修正后，从同一夹具重新清理
  artifact/job 的最新当前源码冷跑为 5/10 在 500ms 内完成全部可见图片，全部解码 p50 496.6ms、
  p95/max 557.7ms，first visual wave p50 122.6ms、p95/max 161.7ms，最终完成 10/10，
  Main long-task max 0ms；
  批量过滤合入后的两次先行冷跑合计 16/20（p50 477.4ms、p95 527.9ms、max 544.4ms）。
  架构定义的“500ms 内开始出现首屏”满足，但 `Serpent-sa65` 的全部可见图片 500ms 硬门禁
  仍未稳定通过，不能把 D.6 或整体 0032 标记完成。另有当前 HEAD 混合媒体基准 3×100 任务
  全部完成、资源失败 0，峰值进程树 RSS 增量 88.3MiB、最大事件循环延迟 73.7ms。100k、
  Windows、真实 NAS/SMB、Eagle/Billfish 用户库、packaged、Computer Use 和人类验收仍未执行，
  相关工单保持 in_progress。详见 [D.6 开发日志](development/2026-08-26-library-performance-architecture-stage-d6-visible-media-queue-development-log.md)。

- **2026-08-26 0032 阶段 D.7 远程元数据快照缓存**：远程库接入用户目录级可丢弃 SQLite
  snapshot；命中时普通读查询走本地只读连接，写入、事务、租约、volatile 表与歧义 SQL
  继续走远端真相源。Online Backup、manifest 原子轮换、身份/schema/quick-check 校验、
  512 MiB 默认缓存预算、窄 `browse_change_sequence` 与当前打开代次 size/mtime 校验、外部
  变更失效和 backup 竞态重建均已接线；本地库不受影响。增加 mount-missing 时合法快照的
  明确只读 degraded open，禁止伪造可写离线库；schema v46/v47 只新增忽略规则与序列帧
  cursor trigger，保留 v45 checksum；快照采用不可变 generation + manifest 指针和 SHA-256/size，
  发布、最终状态门禁、回滚与全目录预算清理由同一目录级跨进程锁串行化。合成 4ms/语句机制
  对照最新结果为远端 browse 2 条查询、缓存 0 条，20.5ms → 8.5ms；这只证明路由，不是 NAS
  实测。真实 macOS arm64 APFS 20k 夹具完整 3/3 通过：目标 20,000、当前 live 19,965；snapshot
  build 3,986.5ms、cached open 576.1ms，browse 主库查询每次 2 条 → 0 条，remote/cached p50
  为 9.3/9.1ms（本地没有 SMB RTT，墙钟不宣称加速）。验证：定向 3 files / 22 passed，完整
  Worker 86 files / 1,245 passed / 22 skipped，资源库可用性 9 files / 207 passed，开库生命周期
  Electron E2E 3 passed（10.8s），typecheck/lint/diff check 通过。真实 SMB/NAS 多机/断线、Windows、packaged、100k 和人类验收仍未执行，
  完整 `npm run test` 仍有 4 个既有环境失败；Luna High 最终双轴复核 P0/P1=0，保留真实
  stale-lock/Windows/SMB 证据缺口，`Serpent-08a344` 保持 open。详见
  [D.7 开发日志](development/2026-08-26-library-performance-architecture-stage-d7-network-metadata-cache-development-log.md)。

- **2026-08-26 0032 阶段 E 监听与恢复**：本地 watcher 事件按库合并、复制中的文件经过
  size/mtime 稳定窗口，网络库改为低频目录 fingerprint/checkpoint；忽略目录在进入前剪枝。
  新增真实进程终止后的文件操作恢复 E2E：父/子 Electron 进程在文件已放置但提交前退出，
  完整等待 lease window 后重启，对账确认 DB、磁盘和 manifest 回滚收敛。watcher/对账与
  library-availability 自动化证据通过，进程恢复 E2E 1 passed / 22.4s；真实 SMB/NAS、
  Windows、断线恢复和 packaged 仍未验证。详见 [阶段 E 开发日志](development/2026-08-26-library-performance-architecture-stage-e-watcher-development-log.md)。

以上增量均属于 0032 的实现进展，不代表整体性能架构完成：20k/100k 目标基准尚未稳定
达标，跨平台/网络盘/打包与人类验收证据缺失，`Serpent-3kfe` 保持 in_progress。

- **2026-08-23 `Serpent-a6f74d` RAW/ARW 预览与 Inspector 元信息**：已实现 RAW
  OIIO 默认 sRGB 路由、`.raw` 注册、受控 EXIF/IPTC/XMP artifact 提取和 Inspector
  字段格式化；本轮补齐了重复生成根因修复、独立全尺寸查看器图像和普通元数据样式，
  真实 ARW 开发态 Electron E2E 已通过，仍待人工视觉、packaged 与 Windows 验收。见
  [开发日志](development/2026-08-23-raw-arw-preview-and-inspector-development-log.md)
  与 [QA 报告](qa/2026-08-23-raw-arw-preview-and-inspector-qa-report.md)。

- **2026-08-22 `Serpent-43d32f` GIF 原生播放**：移除动画 GIF 的 webm_proxy 主动生成（azf6 考古确认动机为预览流畅度取舍；该路径 Windows 长期失败，每 GIF 白跑一次 FFmpeg；`<img>` 原生渲染无失败信号，按需语义不适配）。hover/Inspector/查看器回归既有 image 分支原生播放，网格静帧不变；开库取消遗留 GIF proxy 任务（GIF_PROXY_RETIRED）。thumbnails 长期失败用例清零；library-availability 完整通过。真实 Electron 视觉验收待人类（GIF-PLAY-001）。见[开发日志](development/2026-08-22-gif-webm-proxy-retirement-development-log.md)。另修复两处源文件控制字节损坏（`8ae08db` 的 library-service.ts NUL、`39ec904` 起 useAssetSelection.ts），恢复 LF 文本属性。

- **2026-08-20 PDF 后续页缩放锚点**：Ctrl+滚轮在第一页看起来像以指针为中心，滚到后续页后偏差很大。根因是页列用常数 `gap`/`padding`，且缩放时未先把视口外页盒改到新尺寸，却按「从内容原点整体乘比例」恢复滚动。已改为页内局部锚点。见 [开发日志](development/2026-08-20-pdf-pointer-zoom-anchor-development-log.md)。

- **2026-08-17 用户验收**：EXTLIB-006 / `Serpent-qn6k` 通过；PERF-004（占位布局 + 去扫光）通过，占位文件名中间省略跟进 `Serpent-n485`；PERF-005 / Eagle 导入仍巨慢，不通过。新开 `Serpent-onch`（插桩热区，阻塞再优化 `7tjg`）、`Serpent-tz35`（有后台处理时查看器必须优先当前操作）。见 [开发日志](development/2026-08-17-eagle-open-progress-and-performance-development-log.md)。

- **2026-08-20 `Serpent-a3415e` 自动更新**：已核对公开 GitHub Release `v0.1.2` 的 macOS DMG/portable ZIP、Windows setup/portable ZIP 及 SHA-256 sidecar；当前 Forge ZIP + Inno Setup 不满足 Electron 原生 Squirrel/NSIS updater 协议。本次已实现 Main-owned GitHub Release 检查、资产校验、安装版打开安装器、便携版下载提示，以及「帮助 → 关于 Serpent」入口；本轮进一步将更新控件收紧到版本行（刷新/下载图标），并在进入关于页时自动检查。更新服务单测 6 passed；macOS 开发态关于入口 E2E 1 passed，当前 macOS arm64 packaged 启动 E2E 2 passed，Windows、真实更新/安装/退出重启旅程待人类验收。见 [研究记录](research/2026-08-20-electron-forge-github-release-auto-update.md) / [开发日志](development/2026-08-20-app-update-development-log.md)。

- **2026-08-17 `Serpent-qn6k`**：Eagle 名称面板去掉「下一步选择的是父文件夹…不能选磁盘根」说明。创建/打开外部库允许把新库建在磁盘根下；没有写权限才报权限不足。把整个磁盘当导入来源仍然禁止。见 [开发日志](development/2026-08-17-eagle-open-progress-and-performance-development-log.md)。

- **2026-08-17 `Serpent-j3ba`**：打开 Eagle/Billfish 进度条左侧主题色点改为垂直居中；复制进度 `xxGB/xxGB` 的分母改为全库源文件总量，不再随当前已读批次增长。见 [开发日志](development/2026-08-17-eagle-open-progress-and-performance-development-log.md)。

- **2026-08-17 `Serpent-qc7v`**：瀑布流占位卡曾把分辨率放在文件名之上，加载完成后变成文件名 + 大小/日期，文字跳动。占位 caption 已与完成卡对齐。分辨率作为可选卡片字段为 P2 `Serpent-rzqj`。见 [开发日志](development/2026-08-17-eagle-open-progress-and-performance-development-log.md)。

- **2026-08-17 `Serpent-o4id` / `Serpent-7tjg`**：未就绪卡片缩略图改为默认文件图标，去掉扫光。Eagle/Billfish 转换再砍软件开销（进度 IPC 节流、合集位置不再 O(n²)、重复 FTS、无意义 existsSync/readdir、缩略图与源文件同趟拷贝）。10 分钟仍是性能目标不是硬超时。见 [开发日志](development/2026-08-17-eagle-open-progress-and-performance-development-log.md)。

- **2026-08-17 `Serpent-4s8b`**：大型 Eagle 打开快完成时曾因 Main 30 分钟墙钟超时失败。打开/转换/导入/导出类 Worker RPC 不再设墙钟超时；外部库归档与 ZIP 导入去掉 GB/条目数产品门（ZIP 导出仍受标准 ZIP 格式限制；RAR/7z 整包内存读取须先解压成文件夹）。10 分钟是性能目标不是硬超时。见 [开发日志](development/2026-08-17-eagle-open-progress-and-performance-development-log.md)。

- **2026-08-17 Eagle 打开进度/错误/性能（`Serpent-lvif` / `sq4i` / `l2at` / `7tjg` / `joz6`）**：打开 Eagle 进度条不再写成 Billfish 或卡在「导入资源库: 验证中」；保存位置先校验再关旧库，尾斜杠/缺失父目录/源内路径有独立错误；转换跳过整文件哈希。卡片布局占位不再空白。真实 2w+ Eagle 库五项门槛待人类计时，路径不进仓库。见 [开发日志](development/2026-08-17-eagle-open-progress-and-performance-development-log.md)。

- **2026-08-16 大型库夹具 v3**：补齐格式多样性（gif/tiff、mp4/webm/mov）、200×200 噪声马赛克，以及图片长边 1% 8K / 3% 4K / 30% 2K / 余量 1K。旧库需 `--reset`。这是 `Serpent-sa65` 的前置，不是该工单本身。

- **2026-08-16 `Serpent-dfgg` / LIB-021 P0**：Windows「从硬盘删除资源库」在缩略图仍打开时 `rmSync` 一次失败（EPERM/ENOTEMPTY），半删后再 reopen 失败并刷 ASSET_NOT_FOUND。已改为删前卸载媒体、中止 `serpent://` 读流、排空媒体任务、WAL checkpoint、重试并改名旁路。待人类验收。

- **2026-08-16 `Serpent-7zp0`**：用户要求把「打开同步资源库」从资源库菜单挪进「打开资源库」选择面板，并删除「重命名资源库」菜单项（改名仍在资源库设置）。用户确认 LIB-020 通过。

- **2026-08-16 `Serpent-pte2`**：资源库菜单改为「打开资源库」「导入资源库」各进一块选择面板（Serpent + 可展开的 Eagle/Billfish），去掉单独的外部库菜单行；菜单「新建资源库」只创建。无库起始创建面板保持打开/导入 CTA。用户确认 LIB-014 / SHELL-004 通过。

- **2026-08-16 `Serpent-ot5r` / EXTLIB-002**：打开/导入面板 Billfish 入口取消置灰，入口可用性已由用户确认；当前新增的 `.BillfishPack` 解压、临时目录清理以及 Eagle ZIP/RAR 等归档来源仍待完整人类验收。

- **2026-08-16 `Serpent-87pd` / PERF-002 人类验收不通过**：COUNT 占位卡与滑动/重排频繁触发使体验更差。已关单。后继 P1 `Serpent-sa65`：1 万资产库、第四档卡片大小、scroll bar 随机拖到新预览位置须在 **0.5 秒内**完成可见预览图解码；禁止空占位卡；须有真实 Electron 解码 benchmark。

- **2026-08-16 `Serpent-e0dw`**：图像测试库对调的 v37/v38 checksum 曾被当成损坏只读。已改写 `schema_migrations`；Desktop 不再提供只读资源库。用户真机确认 COMPAT-001 通过。资源库可用性底线套件为 `npm run test:library-availability`，资源库相关改动必须完整跑完。

- **2026-08-16 `Serpent-e0dw`**：图像测试库对调的 v37/v38 checksum 曾被当成损坏只读。已改写 `schema_migrations`；Desktop 不再提供只读资源库。用户真机确认 COMPAT-001 通过。资源库可用性底线套件为 `npm run test:library-availability`，资源库相关改动必须完整跑完。

- **2026-08-16 `Serpent-dw9a` / `Serpent-768x` / `Serpent-cljb` 收口中**：
  `dw9a` 已实现主库损坏恢复梯度（主库→两份轮换备份→Assets 抢救，无只读档）、
  行级悬空 revision 可见/自动修复、内容指纹重定位；`768x` 已实现 Eagle
  外部库导入/打开二级菜单、打开 Eagle 时先校验源再填写名称并选择 Serpent 保存位置，以及资源库根目录虚拟节点；
  `cljb` 已改为视频原始播放优先，只有真实 codec/decode 失败才为该项按需生成或
  复用 proxy。lint、typecheck、定向 Worker/单元与相关 Electron E2E 已通过。
  当前主线门禁已通过（421 个测试文件、3709 个断言；搜索性能 5/5；Electron E2E
  80 passed / 3 skipped）；生命周期 guard、导航树层级覆盖和 Inspector 恢复入口断言已追加，
  真实 Eagle 小库、Windows/packaged、
  三条工单暂不写成最终关闭。`dw9a` 已补恢复报告摘要/打开入口和已知位置候选探测；候选探测接入后的 Renderer 首帧空白回归已修复，并由 4 项相关 Electron E2E 复跑通过；真实物理损坏重启与平台证据仍保留。

- **2026-08-28 资源库打开 UX 产品修订**：资源库是安全边界。打开/切换若持续超过 3 秒才显示简洁的资源库身份和切换入口；在文件夹、合集、标签、回收站摘要与首批资产查询形成一致快照前，不展示部分首屏，也不保留旧库导航。普通浏览、搜索、缩略图和 AI 仍按渐进式规则运行。实现与验收以 `docs/internal/ui/0006-progressive-loading-ux-principles.md` 为准。

- **2026-08-14 晚间用户反馈（先开单）**：
  THUMB-006 / `Serpent-lpnt` 人类验收通过（残缺/缺失图像能生成正常缩略图；重复单 `Serpent-k2zw` 一并关闭）。
  P0 `Serpent-oq86` Windows 平铺卡片上下抖动：用户确认通过（CANVAS-038）。
  新开 P0：`Serpent-tumv` 资源库打开安全边界（LIB-018）：超过 3 秒才显示简洁身份提示，结构确认后再进入主界面；原则见 `docs/internal/ui/0006-progressive-loading-ux-principles.md`。
  新开 P1：`Serpent-esuj` 查看页模糊→原图快慢不一且升级重置视图（VIEWER-027）。
  `Serpent-g8u9` Windows F2/Delete：链接与托管同等操作；Delete 默认进回收站且不弹确认（托管→应用回收站，链接→系统回收站）。已去掉链接删除确认框与主进程「删除链接源文件」危险确认。COMMAND-002 / COMMAND-005 / SHORTCUT-001 待 Windows 再验。Ctrl+V 另议。
- **2026-08-14 大批量浏览卡顿与框选**：窗口化 + 全量布局几何框选 + 解码并发逻辑核−3。
  用户确认 PERF-001 / CANVAS-036 通过（`Serpent-yti0`）。新开 P1：Windows 打开后
  浏览画布出现残留小框选 UI（SELECT-016 / `Serpent-er9g`），已实现初始隐藏与滚动坐标修复，待 Windows
  真机验收。其余晚间 P1 已实现并有定向自动化证据，待人类/Windows 验收：
  `Serpent-ni8w` / `lf16` / `nd35` / `7hri` / `4mlf`。
- **2026-08-15 瀑布流截断白区（Serpent-1s3d）**：根因确认是滚动反向时
  `scroll → rAF → setState` 让旧切片在新视口已经绘制后仍存活，`spacerBefore` 因此落到
  视口下方；3 屏/8 卡的跑道不足以覆盖一次快速反向跳跃。滚动监听现在直接发布最新窗口，
  跑道提高为 `max(1200, 视口×5, 卡片×12)`，仍保留窗口化和统一槽位高度。
  定向 E2E、typecheck、lint 通过；macOS Computer Use 在 477 项资源库的 Value:3/2/1
  各执行 10 次快速滚动并以 10fps 采集画面，未见截断白区。2026-08-15 用户确认至少 10 次快速滑动
  未出现截断式问题，CANVAS-037 人类验收通过；Windows/packaged 未执行。
- **2026-08-13 链接文件夹层级与导入卡顿**：`Serpent-a9vh` 用路径前缀虚拟子目录
  （`lfv:{root}/{path}`）让链接文件夹按磁盘层级出现在侧栏与画布；导入后不再显示
  操作提示文案。缩略图/色板/OIIO 不再用 `asset.changed` 全量刷新网格，
  `library.changed` 也不再重载资产列表（`Serpent-yti0`）。
- **2026-08-06 新增 UI 反馈修复**：拖拽导入提示使用主题画布色 50% 半透明背景，保留虚线边框、
  图标和文字并让底下资产保持可见；3D 查看器 HDRI 当前值控件已统一为与「显示模式」相同的
  下拉控件样式，并将选择器锚定到环境光控件右侧，避免左对齐导致与其他 toolbar 控件重叠。
  `Serpent-h2uj` 已获用户确认通过；`Serpent-osbd` 待用户视觉验收。
- **2026-08-06 3D 模型缩略图**：`Serpent-pjx2` 的离屏帧 IPC 载荷解析根因已修复；
  隔离 userData 的真实 Electron 缩略图格式矩阵通过（OBJ/MTL、glTF + `.bin` companion、
  GLB、STL、FBX 共 5/5），每项证明卡片图片实际解码。另修复 glTF 内嵌 `data:` buffer
  被 Renderer/offscreen CSP 拦截的问题。`MODEL-001` 已加入待人类验收；Computer Use、
  packaged 与 Windows 尚未执行。
- **2026-08-06 3D 光照、Info 与 HDRI 手势收口**：离屏缩略图生产路径已恢复默认内置
  HDRI 环境光，失败时保留 key-light 降级；查看器非阻塞提示统一为共享 `Notice tone="info"`；
  HDRI 旋转支持右键拖拽和 Ctrl+左键拖拽（macOS 触控板/Windows 鼠标）；选择器预览扩大到
  `144×82px`，名称改用较小 caption 并限制占宽。`MODEL-001`、`MODEL-003`、`MODEL-004`
  已同步验收步骤；真实 Computer Use、packaged、Windows 尚未执行。
- **2026-08-06 PBR 贴图通道预览**：认领 `Serpent-61je.2`，新增基于文件名的只读
  PBR 通道识别与显示策略。Base Color/Normal 保持原始颜色语义，Roughness/Metallic/
  Height 使用中性灰度，Smoothness 使用反转灰度，Metallic-Roughness 打包贴图保留
  RGB，并在图像查看器显示 Info 说明。单测 `1 file / 9 passed`、typecheck 和 PBR
  Electron E2E `1 passed (4.4s)` 已通过；测试 fixture 使用不同像素值避免真实内容重复
  对话框阻断矩阵导入；Computer Use、packaged、Windows 尚未执行。
- **2026-08-06 Info 通知布局**：新增 `Serpent-91pn`，定位为通知栈固定 `520px` 宽导致
  短消息右侧保留大段空白；现改为内容自适应宽度并保留最大宽度上限。`NOTIFY-002` 已加入
  待人类验收；既有 `organization-search-trash.test.ts` 完整回归 `4 passed`，本次窄窗
  内容宽度断言定向回归 `1 passed`。窄窗口下通知条目改为按内容收缩，避免
  `min-width: 280px` 与 `width: 100%` 子项将通知栈撑到 viewport 上限；用户视觉验收仍待执行。
- **2026-08-06 上下文菜单 pointer/portal 回归**：修复菜单项仅依赖 `mouseenter` 时
  pointer hover 后焦点未落地的问题；一级菜单改为布局阶段同步提交定位，避免首帧仍在
  `-9999px`；二级菜单使用同步打开状态幂等化 focus/click/hover，避免标签选择器 portal
  短暂隐藏并把点击落到资产网格。`context-menu.test.ts` 完整回归 `10 passed`，
  `organization-search-trash.test.ts` `4 passed`，相关偏好/元数据路径定向通过。
- **2026-08-06 最新主线复跑**：`npm run verify:mainline` 通过：单元/Worker
  `352 files passed / 3076 tests passed`、搜索性能 `5 passed`、主线 Electron E2E
  `72 passed / 3 skipped`；当前 HEAD 的 lint、typecheck、extension verify 均通过。
- **2026-08-06 当前 HEAD 打包阻断**：`npm run package` 在 `prepackage` 的
  `media:verify` 阶段停止；macOS arm64 媒体 bundle 尚未有可验证的不可变 HTTPS 来源和
  SHA-256/manifest SHA-256 pin。该阻断属于发布制品供应链，未用旧包或跳过 provenance 伪造
  packaged 证据；Computer Use、packaged 与 Windows 仍未执行。
- **2026-08-06 HDRI 选择器**：`Serpent-pd6k` 已完成当前值仅显示环境光名称、选择器显示
  更大内置预设缩略图并移除「自定义」入口；旧 `custom` 持久化值回退默认预设。
  `model-viewer` 真实 Electron E2E 3/3 通过，包含四张预设缩略图实际解码与尺寸断言。
  `MODEL-002` 已加入待人类验收；Computer Use、packaged 与 Windows 尚未执行。
- **2026-08-06 HDRI 右键旋转**：`Serpent-xjcy` 的现有实现已核对，右键 pointer 横向拖拽通过
  `environmentYaw` 更新 `scene.environmentRotation.y`，并保留中键相机操作；场景 composer
  单测通过。`MODEL-003` 已加入待人类验收，Computer Use、packaged 与 Windows 尚未执行。
- **2026-08-06 通知堆叠**：`Serpent-0k52` 已将通知控制器从单值优先级通道改为带独立
  生命周期的通知栈；Renderer 在同一 portal 中垂直排列通知，并支持逐条关闭。
  `NOTIFY-001` 已加入待人类验收；`npm run typecheck && npm run lint &&
  npm run test:unit -- tests/unit/toast-notifications.test.ts` 通过（unit 304 文件、
  2257 passed、1 skipped）；Computer Use、packaged 与 Windows 尚未执行。
- **2026-08-06 文件名显示**：`Serpent-kmgw` 修复卡片普通文件名路径中内联 span
  阻止中间省略的根因；长文件名卡片与 Inspector 的定向 Electron E2E `1 passed`，
  `TITLE-001` 已加入待人类验收。Computer Use、packaged 与 Windows 尚未执行。
- **2026-08-06 格式过滤预设**：`Serpent-1d4w` 已确认实现从图像、视频、音频和
  3D 格式注册表派生 chip，并保留文本 token；注册表覆盖单测 `1 file, 4 passed`，
  typecheck/lint 通过。`FILTER-001` 已从历史不通过转为待人类验收；Computer Use、
  packaged 与 Windows 尚未执行。
- **2026-08-06 主题色设置折叠**：`Serpent-siwm` 移除 `ThemeColorSettings` 的
  `defaultOpen`，恢复通用设置折叠默认值；`SETTINGS-004` 已加入待人类验收，并补充
  macOS 设置 E2E 的展开/收起断言。Computer Use、packaged 与 Windows 尚未执行。
- **2026-08-06 macOS Dock 图标**：`Serpent-o71z` 已定位为 `app.dock.setIcon()`
  直接读取贴边的 `app.png`；Electron runtime 无法将 `app.icns` 解码为
  `nativeImage`。现生成带安全边距的 `app-dock.png`，macOS 运行态优先读取该 PNG，
  `.icns` 仍供 packager 使用。路径单测、资源生成、typecheck/lint 已通过；
  `PLATFORM-001` 已加入待人类验收。Computer Use、当前 HEAD packaged 构建与 Windows
  尚未执行。
- **2026-08-06 主线回归收口**：`Serpent-32p` 补齐 Masonry 原始滚动回放对用户主动滚动
  的取消，并将回收站/元数据/文件夹定位回归纳入当前工作树复测。该修复已包含在当前
  `npm run verify:mainline` 证据中；`CANVAS-021` 仍待用户拖拽与滚动验收，packaged
  与 Windows 未执行。

- **2026-08-04 Renderer 诊断**：`Serpent-lyf8` 已补齐开发态与 packaged 的 Renderer
  `console-message` error、`render-process-gone`、`unresponsive`/`responsive` 以及
  App child-process 退出日志；定向单测、lint、typecheck 通过。真实崩溃、GPU、Windows
  packaged 与 Computer Use 仍待执行。
- **2026-08-04 扩展导入契约**：`Serpent-u9yv` 已将扩展 URL 保存与浏览器上传统一接入
  `prepareOrExecuteImport` 导入内核，URL 下载安全校验仍保留在扩展边界；定向 Worker
  测试 55/55、lint、typecheck 通过，EXT-002 真实扩展和 packaged/Windows 复验仍待执行。
- **2026-08-04 对话框快捷键审计**：`Serpent-xdmu` 补齐序列帧导入/设置弹窗的全局
  Escape 栈和导入弹窗焦点陷阱；定向单测 16/16、lint、typecheck 通过，全部模态层的
  Enter/Esc 仍待真实窗口人类验收。

## 2026-07-27 画布精确锚点与序列图

- `Serpent-32p` 的侧栏/窗口重排锚点已按用户硬性要求收口：拖动中冻结重排，松手后以拖动前同一资产内部点为锚，连续两帧稳定后结束补偿；macOS 冷启动真实源码实例双向拖动均保持 `clientY=125`，提交 `2fa3cd5`。
- `Serpent-j8dl` 序列图形成待验候选：单文件/文件夹/链接目录自动识别连续编号图片，缺口拆段且至少三帧；支持解散、手动创建和 1–240 FPS；卡片/Inspector/查看页提供逐帧预览与播放；SQLite schema v23 持久化资产组关系。详见 [`0022 规格`](implementation/0022-image-sequences-and-viewer-transforms.md)。
- 图片、视频和序列查看页新增仅影响显示的顺时针 90°、水平镜像、垂直镜像。相关 89 项定向单元/Worker 测试及 1 条生产式 file:// Electron E2E 通过；IMAGESEQ-001/002 与 VIEWER-024 已进入待人类验收。Windows、packaged 与完整主线仍未验证。
- 2026-08-02 `Serpent-ls2p` 继续收口查看器交互：旋转入口已移入图片/视频/序列底部 toolbar；新增与资产菜单同款的图片/视频/序列右键操作菜单（旋转、双向镜像、适应窗口、全屏），并保留轻微透明模糊。定向类型、lint 和 5 项变换动作单测通过；`VIEWER-026` 待 Windows/macOS 人工视觉验收。

## 2026-07-25 产品待办入池与工单卫生

- 产品负责人新增待办：**ignore**（`Serpent-v6m3`）已完成实现，支持托管/链接文件、文件夹和后缀的持久化忽略、扫描/浏览/搜索过滤、显示隐藏切换、资源库设置及恢复入口；资源库级规则已迁移为可编辑 `.serpentignore`（兼容常用 Git 忽略语法，迁移 v26），当前待人类验收；文件夹级删除回归反馈记录为 `Serpent-nplj`。
- **常用媒体格式**（`Serpent-aav1`）正在实现；Windows 本地 bundle、真实 Worker 解码/代理矩阵和开发态 Electron 媒体预览证据已有，但 Windows/macOS 打包应用查看/播放与人工验收尚未执行，不能标记完成。
- 2026-07-26 媒体验收补充：用户已明确验收通过 SVG、TIFF、TGA、EXR、ARAW（按用户原文）和 PSD；后续需求已拆为 `Serpent-aoj0`（EXR 多通道 + 色彩空间读取/选择，P2）与 `Serpent-oc6g`（RGBA 单通道/组合查看器，P3）。
- **浏览器扩展拖拽树状保存菜单**（`Serpent-c0ml` / REQ-EXT-005）：圆环 Hotbox 已替换为思维导图双栏（v7）；**EXT-010 待人类验收**。原 EXT-009（径向）已撤回。
- 工单卫生：关闭 14 条僵尸 open（实现已完成、验收已通过或已被新工单取代）；重建 `Serpent-ak94`（EXT-003）、`Serpent-u9yv`（EXT-002）。agent 查队列见 `docs/internal/agent-work-queue.md`。
- **Inspector AI 刷新**（`Serpent-c9r3` / REQ-INSPECT-006）：清除或生成 AI 信息后右侧信息栏须立即更新，未实现。
- **2026-07-25 晚**：工具栏后台任务直出（`9gt2`）、浏览总数量/全选全部+重数据懒加载（`6w7n` P1）、type-ahead 跳转（`lfo1` P3）、视频倍速样式（`gplm`）、全屏隐藏光标（`c3lf`）。见 backlog「2026-07-25 补充」。
- **2026-07-25 快捷键与 Inspector**：筛选后快捷键收口 epic（`Serpent-x78x` / REQ-COMMAND-004）；视频 D/F 逐帧、小键盘 `.` 适应窗口 + X/C 倍速档（`Serpent-soii`）；**全局音量 P1**（`Serpent-8w6x` / REQ-VIEW-017）；Windows 文案「在文件浏览器中显示」（`Serpent-a74i`）；AI 描述 textarea（`Serpent-vo24`）。原则文档 [`docs/internal/ui/0003-keyboard-shortcut-ux-principles.md`](ui/0003-keyboard-shortcut-ux-principles.md)。均未实现。
- **2026-08-01 最新验收反馈**：合集创建输入焦点偶发失效为 P0（`Serpent-to9y`）；合集 F2/Delete 与非空删除确认（`Serpent-b7uy`）；硬盘删除确认/Shift+Delete 回归（`Serpent-wuma`）；瀑布流 Tab 单选与 Shift 连续选择（`Serpent-xzmz`）；文件夹卡片圆角（`Serpent-kttg`）、标签 hover 二级定位（`Serpent-hn9u`）和通知按钮视觉（`Serpent-agyz`）已完成代码收口。合集资产跳转来源文件夹（`Serpent-udj5`）按用户要求暂记后续；本轮硬盘删除、媒体句柄释放与瀑布流恢复已获用户验收，通知撤销入口继续收口为无边框回撤图标。
- **2026-08-01 复验结果**：合集创建焦点、合集删除语义、合集 inline 重命名、文件夹卡片圆角、标签 hover 基础行为、合集递归、submenu 生命周期、Windows 硬盘删除与删除前释放媒体句柄、瀑布流原布局恢复、删除通知无边框回撤图标与恢复后刷新均已通过用户验收。
- **2026-08-01 Windows 主菜单**：Windows 隐藏原生 menu bar 后，原设置入口已替换为点击打开的主菜单；菜单项拆分为文件、编辑、资源库、窗口、关于、设置。二级菜单默认不展开并以浮动面板呈现，设置直接打开原设置中心，窗口承载后台任务/诊断日志；关于拆分为独立的「关于 Serpent」产品信息对话框与「开源组件与许可」依赖说明对话框，前者提供 GitHub、版本信息。macOS 原生 menu bar 与齿轮入口保持不变。定向单测、typecheck、lint 与壳层 E2E 已通过，Windows 主菜单相关路径已由用户验收通过（`Serpent-yne1`，2026-08-02）。

## 2026-07-18 MVP 循环前沿

- 当日已合流多批可编码增量（查看页直出/视频控件、作者元数据、空态文案、命令注册表、合集菜单成员过滤、智能合集校验与计数、侧栏省略、搜索 snippet 去重、递归来源角标、壳层对齐、GIF 控件与元数据、Option 拖拽复制光标等）；证据与验收 ID 见 `docs/internal/qa/human-acceptance-checklist.md`。
- **2026-07-18 晚验收**：FILTER-013/014、SEARCH-005、NAV-005、SHELL-015/016、META-008、PALETTE-002 人类验收通过；SHELL-017、FILTER-015、VIEW-007 不通过/布局反馈。第五批反馈已入池并开单（`mvp-fifth-batch` 标签）：过滤交互重做、排序去相关性、画布 resize 重排、查看返回保视图等，见 `docs/internal/implementation/mvp-ui-ux-requirements-backlog.md`「2026-07-18 第五批」。
- **澄清队列**：`Serpent-w3b` 已于 2026-07-19 全部裁决或撤回（详见 backlog「集中澄清队列」）。跟进实现：`Serpent-toh`（目录计数全后代）、`Serpent-mqp`（标签管理工作区）、`Serpent-svc`（主题/语言默认跟系统，已实现待验 THEME-017）、`Serpent-5fq`（反选 Ctrl+I / mac Edit 后续）；复制粘贴走系统剪贴板（`Serpent-vgp`/`w29` 已解阻塞）；删除语义 `Serpent-ekj`/`9zc`/`5no`。
- **人类验收**：清单中「待人类验收」项以 `docs/internal/qa/human-acceptance-checklist.md` 为准；状态只能由用户本人改写。2026-07-21 新增待验：FOLDER-015（`Serpent-koy` 混合选中共通删除）、VIEWER-020（`Serpent-noz` 查看页 <>/x 自动对比）。
- **2026-07-19 晚间反馈**（已入需求池与 beads，未实现）：查看页视频逐帧/`Ctrl±2s`（`Serpent-sk1`）、视频缩放（`190`）、滚轮指针缩放（`yo0n`）、切图 mip 式加载（`eh07`）、去掉「安全预览」文案（`dl23`）、亮色面包屑 hover（`xwi1`）、无库态可选已有库（`y0au`）；SVG 原图矢量查看已在本轮接入，并由用户验收通过（2026-07-26）。详见 `mvp-ui-ux-requirements-backlog.md`「2026-07-19 晚间反馈」。
- **2026-07-20 AI 配置/反馈**：BYOK 自定义端点 + F1–F7（眼睛图标、token 按钮、AI 角标、编辑转人工、右键清 AI、任务进度条、自动连接状态）已实现/收尾；待人类验收 AICFG-002–005、INSPECT-AI-001、MENU-AI-001、JOBS-001。F8 设计讨论待用户（`Serpent-1us6`）。
- **2026-07-21 媒体恢复**：MEDIA-003 已在 Worker 实现历史 `FFMPEG_REQUIRED` /
  `OIIO_REQUIRED` 预览的组件探测、自动重新入队和单会话防循环；定向媒体回归
  37/37、缩略图队列回归 38/38；已补充媒体自动修复 Electron E2E，但当前
  Windows Electron 启动参数阻断，Windows 真实 Electron/用户验收仍待执行。
- **2026-07-21 Windows 无边框壳**：产品要求去掉系统标题栏与菜单栏，顶栏右上角自绘窗口控件（`Serpent-znex` / SHELL-024）；已实现，待 Windows 人类验收。既有 Windows 工单（`j5x`/`bwb`/`itr`/`omn`/`6k1`/`2vn`/`d8u`）仍排队，本回合优先 znex。

## 当前方向

v0.1.0 继续收口 0001–0010 的桌面主线，并纳入真实使用反馈确认的 0013–0019 产品化范围。0011 通用 CLI 已撤回，不属于当前或 v0.2.0 的实现入口；自动化以 Desktop Console、受控脚本和嵌入式 HTTP MCP 为准。0012 已完成 macOS 开发态验收；0014 形成候选 `f1330a7`，但新反馈确认 Inspector、框选修饰键、瀑布流、完整文件菜单、应用壳、目录浏览、标签、双语和主题仍属于 MVP 待办。

## 当前前沿

1. **P0 发布阻断**：0006 不可变媒体二进制发布来源与 receipt、packaged media playback；
   建立真实 Windows runner 并执行跨平台矩阵。
2. **P0 产品正确性**：0018 Label 退役及 0019 Inspector、框选、瀑布流、clock 图标和菜单输入模式已形成实现提交 `5b8b8fe`；真实 Electron E2E、Computer Use 与双轴审查已完成。用户已验收 Inspector 标签、瀑布流横向优先以及等比无框轻圆角预览；最新资产身份区居中布局待其查看。
3. **P1 MVP 产品化**：0016-A 资源库菜单、可点击面包屑、历史导航和普通/链接统一树已落地（SHELL-004、NAV-001–003 待人类验收）；壳层装饰清理与菜单分组/快捷键显示已由用户验收。下一步完成 0015 命令注册表/本地化/主题、0017 文件夹与文件操作、0018 批量标签过滤。详细同步见 `docs/internal/development/0015-0016-progress-sync.md`。
4. **P1 验证收口**：0012 已完成 macOS Computer Use 与截图验收；0007 的 relink v3 已关闭已知文件所有权风险，仍需真实 UtilityProcess kill/restart、macOS Computer Use 与 Windows；0004 待按当前树复审修复真实行为缺陷，并补打包后与 Windows 证据；
   再完成 0005 packaged 搜索冒烟。
5. **P2 外部旅程**：补 0009 范围分析/清空 UI 与密钥边界决定；完成 0008 真实浏览器扩展
   往返和 0010 大库/跨平台往返。
6. **最终完成审计**：跨资源库复制、视频/GIF 悬停预览、NAS 断线只读、10 万资产冷启动
   3 秒，以及跨切片 packaged/Windows 主线。

## 2026-07-19 Windows 开发态交互审计

- 在 `codex/windows-adaptation` 当前源码上以隔离 userData/临时资源库运行真实 Windows Electron；启动 smoke 通过，基础 Ctrl/Shift/Ctrl+Shift 选择、框选、F2 原地重命名、Explorer 右键文案、普通拖动移动、查看切图/返回与切范围退出已获得 Windows 实机证据。完整矩阵见 `docs/internal/qa/2026-07-19-windows-interaction-audit.md`。
- 用户点名并实机确认三项 P1：平铺 caption 高度模型错误导致 13/13 缩略图横向留白（`Serpent-omn`）；侧栏/窗口收窄后 grid 保留旧 min-content 宽并遮挡资产、视觉锚点丢失（`Serpent-itr` / `Serpent-32p`）；图片查看普通 wheel 不缩放（`Serpent-6k1`）。
- 同轮新增 Windows 原生菜单默认英文并暴露 Reload/DevTools/网页 Zoom（`Serpent-j5x`）、原生文件对话框中英硬编码混杂（`Serpent-bwb`）、文本输入无编辑右键菜单（`Serpent-d8u`）、Alt 拖拽复制未完成且提示误写 Option（`Serpent-2vn`）。
- 这只是开发态 UI/交互审计，不代表 Windows 平台完成：125%/150% DPI、多屏、真实媒体 bundle、packaged/安装器、签名、升级卸载与全量 `verify:mainline` 仍未验证；P0 Windows runner 仍是发布阻断。

## 2026-07-17 第二批用户反馈排期与 Wave 1 启动

- 产品负责人第二批直接反馈已按项目规则进入需求池并排期：选中描边外扩加粗与 Shift 悬停双圈消除（REQ-SELECT-003）、目录高亮仅改背景（REQ-NAV-005）、强调色绿改蓝（REQ-THEME-004）、滑块小巧中性色（REQ-CANVAS-007）、预览图四角圆角（REQ-CANVAS-008）、AI 搜索按钮与搜索框加宽（REQ-CANVAS-006）、通知淡出（REQ-SHELL-010）、新建资源库去侧边栏/「01」（REQ-SHELL-008）、冗余装饰文案清理（REQ-SHELL-009）、文件夹复制路径/访达打开（REQ-MENU-006）、文件夹原地编辑（REQ-FOLDER-007）、回收站预览丢失（BUG-TRASH-001）、侧栏拖拽调宽（REQ-SHELL-007）、资产拖拽移动/删除（REQ-DND-001/002）、多标签+宽高比+分辨率过滤（REQ-TAG-002 解冻、REQ-FILTER-009/010）。排期表见 `docs/internal/implementation/mvp-ui-ux-requirements-backlog.md`「2026-07-17 第二批反馈排期」。
- Wave 1 状态（2026-07-17 中午更新）：workflow 因 API 配额 403 中断，**T3 回收站预览修复已完整落地并合流 `d4de957`**（根因：artifact 解析 SQL 误过滤 deleted_at；worker 四列齐，E2E/视觉待补，TRASH-004 已进待人类验收）；T1/T2/T4 实现 agent 留有大量半成品，由主 agent 顺序检视补齐后合流，不再重开 agent 集群。审查偏差如实记录在 `docs/internal/development/0015-0019-ux-feedback-wave1-development-log.md`（广度 3/6 通过 + 主 agent 深审；2 sonnet 深审 + security 广度未执行）。eslint 已忽略 `.claude/**`（agent 工作树不再被 lint 扫描）。
- Wave 1 全轨道合流完成（2026-07-17 下午）：T1 视觉修饰包 `f93f9f4`（9 REQ：选中外扩环+Shift 双圈根因、目录高亮仅背景、蓝色强调色 color-mix 派生、小巧中性滑块、预览四角圆角、AI 按钮星芒图标+搜索框加宽、toast 淡出状态机、新建资源库去 01 侧栏、冗余英文装饰清理）、T2 文件夹菜单命令 `e257a19`（REQ-MENU-006 全链路，worker 7/7）、T4 文件夹原地编辑 `9f175ad`（REQ-FOLDER-007，删除 FolderRenameDialog/useFolderActions，CreateDialog 收编为纯资源库框）。合流门禁：typecheck/eslint 0 findings/unit 431 passed/worker scoped 88 passed。新增待人类验收 9 项：MENU-018/019、SELECT-008、NAV-004、THEME-001、CANVAS-020/011、SHELL-007/008；MENU-016/017 已注明由 MENU-019 原地流程接替。E2E 由主 agent 后台集中执行中，结果补入开发日志。
- Wave 2 全轨道落地（2026-07-17 傍晚）：T5 侧栏拖拽调宽 `0ae84f5`（REQ-SHELL-007，版本化偏好+拖拽 hook+双击重置）、T6 资产拖拽 `c9d75d1`（REQ-DND-001/002，纯决策模块+复用 move/trash 命令，顺带激活链接行「复制到链接文件夹」拖放）、T7 过滤增强 `308e5b0`（REQ-TAG-002 多标签选择器、REQ-FILTER-009 宽高比预设 ±5%、REQ-FILTER-010 新 long_edge 字段+1K/2K/4K 分桶）。全部为主 agent 顺序实现（配额约束）；门禁：typecheck/eslint 0 findings/unit 454/worker search 69 passed。新增待人类验收 6 项：SHELL-009、DND-001/002、FILTER-009/010/011。E2E 适配：4 处文件夹创建步骤改写为原地流程、6 处标签过滤步骤适配新选择器。多标签过滤冻结正式解除并交付。
- Wave 3 第一步完成（2026-07-17 晚）：真实应用 11 表面截图审查（`docs/internal/qa/evidence/wave3-ux-audit/`）+ 静态扫查。视觉确认达标：蓝色强调色、选中外扩环、预览圆角、回收站预览保留（BUG-TRASH-001 视觉确认）、原地编辑、过滤预设。本轮修复：16 个对话框装饰英文 eyebrow 全清 + 内联 hex token 化（REQ-SHELL-009 扫尾）、过滤面板超高内部滚动。待办与 7 项提案（工具栏折叠/激活过滤徽标/资产原地重命名/评分可读性/查看页胶片条/回收站打磨/通知历史）见 `docs/internal/reviews/2026-07-17-wave3-ui-ux-audit.md`，待用户拍板后入池。
- Wave 3 追加收口（2026-07-17 晚，`56685f5`）：REQ-VIEW-001 查看页类型小字移除（截图确认，VIEWER-002 待验收）、P3 回收站卡片原位置可读（资源库根目录/父目录，TRASH-005 待验收）。
- Wave 1–3 交叉审查与门禁收口（2026-07-17 晚，主 agent 执行）：5 路只读交叉审查（2 深度 Standards/Spec + 3 广度 regression/dead-code+a11y/security），0 HARD 架构违规、12 项 REQ 全部真实实现。审查抓出并已修复 3 个真 bug：多标签排除 SQL 占位符未绑定（≥2 个排除标签时查询报错）、long_edge 分辨率预设不触发防抖搜索、切换浏览范围后 long_edge 隐藏过滤残留；另删孤儿 `.eyebrow` 选择器、补 worker 回归用例。wave 遗留 E2E 测试债 3 处已适配：查看页媒体类型小字断言 2 处（REQ-VIEW-001 已删除该文案，断言改为 serpent:// scheme 证明）、旧对话框式建文件夹步骤 2 处（library-lifecycle、managed-move）。全量门禁：typecheck pass、eslint 0 findings、unit 457 passed、worker 600 passed + 1 skipped、E2E 62/62 passed。审查文档 `docs/internal/reviews/2026-07-17-wave1-3-cross-review.md`；后续项（resizer 键盘 a11y、约 110 处 hex token 债、DnD E2E 缺 spec 要求、chip 全清、旋转视频尺寸既有问题）已记录在案。待人类验收条目以清单为准，状态只能由用户本人确认。
- AGENTS.md 验收纪律新增 #12：自动化测试一律后台运行，不抢占用户前台；E2E 由主 agent 集中串行执行。
- 同步校准：NAV-001/NAV-002/MENU-015/016/017 已在需求池标记人类验收通过（用户 2026-07-17 逐项确认）。
- 第三批反馈落地（2026-07-17 晚，主 agent + 3 编码/测试 subagent 并行）：需求池新增 K 节 5 条并全部实施。① REQ-FOLDER-008/REQ-FILTER-012 文件夹递归显示与递归搜索——调查发现 worker/协议早已支持 `recursive` 布尔（WITH RECURSIVE CTE），仅需渲染层 3 处翻转（浏览/会话恢复/搜索范围），根目录范围除外；孙级深度 worker 回归 + 新 E2E `folder-recursive-scope`。② REQ-DND-003/BUG-DND-001 拖拽预览与高亮——根因为 hover 特异性（0,3,0）压过 drop-target（0,2,0）+ 行子元素 dragenter/leave 抖动；修复为特异性提升、`.nav-row > *` pointer-events 豁免、relatedTarget 守卫、链接行补高亮；`setDragImage` 自定义 96×72/0.6 透明度/圆角预览带多选徽标（新模块 asset-drag-preview.ts）。③ REQ-MENU-007 多选 Inspector 标签批量——调查发现右键菜单批量早已就绪，真缺口是 Inspector 只作用主资产；修复为决策模块 inspector-tag-target.ts + 三个回调分发 + 批量后 chip 刷新 + 「将应用于 N 项资产」提示。门禁：typecheck pass、eslint 0 findings、unit 467、worker 601+1 skipped、E2E 63/63。新增待人类验收 5 项：FOLDER-001、FILTER-012、MENU-020、DND-003、DND-004。开发日志 `docs/internal/development/0015-0019-ux-feedback-batch3-development-log.md`。后续项：worker 标签批量逐项跳过报告、Inspector 评分批量、多选菜单 reveal/copy-path。
- 0015-A/B 命令注册表基础设施（2026-07-17 晚，4 个 subagent + 主 agent 集中门禁）：REQ-COMMAND-001 从「基础设施缺口」推进为部分实现。核心注册表 `src/renderer/commands/`（平台感知快捷键、分组排序、可见性/禁用原因解析，11 单测）；资产单选右键菜单为首个消费方——12 条命令定义 + 零布局重排接入（label/shortcut/disabled/reason 按 id 查注册表，动态行原样），注册表规则与旧内联条件逐条比对无分歧，45 单测锁定。同轮补齐 REQ-MENU-007 的 worker 逐项跳过报告：tag.assign/remove 未知 assetId 逐项跳过（不再整体抛错），响应带 skipped 明细，通知「跳过 N 项（资产不存在）」。全量命令盘点（7 表面逐条清单）作为后续接入地面真源。门禁：typecheck pass、eslint 0 findings、unit 528、worker 603+1 skipped、E2E 63/63。开发日志 `docs/internal/development/0015-command-registry-foundation-development-log.md`。后续：多选菜单/文件夹菜单/工具栏接入、快捷键匹配器统一、Inspector 评分批量。基础设施增量，无新增人类验收条目。
- 0015-C 菜单表面全量接入 + 评分批量（2026-07-17 晚，两波 4 个 subagent）：多选菜单 7 条、侧栏三菜单（文件夹/合集/智能合集）11 条接入注册表，均零布局重排且与旧条件逐条无分歧；快捷键展示与事件匹配统一为 ShortcutChord + matchesShortcut（旧 asset-command-shortcuts 双份定义删除，防漂移）；REQ-MENU-007 收官——新批量命令 `asset.rating.set`（单事务只写 rating 列、逐项跳过），Inspector 星级多选批量，提示语改为「标签与评分操作将应用于 N 项资产」。门禁：typecheck pass、eslint 0 findings、unit 610、worker 608+1 skipped、E2E 63/63。新增待人类验收 1 项：MENU-021（评分批量）；并修复清单中 COMMAND-001 的失效测试链接。开发日志 `docs/internal/development/0015-command-registry-menu-adoption-development-log.md`。后续：工具栏接入、更多命令快捷键、本地化/主题（等澄清 #11）。

## 2026-07-17 0017 第三增量：托管文件夹右键菜单与真实重命名

- REQ-MENU-005 部分落地：统一目录树中托管文件夹获得共享组件右键菜单——「新建子文件夹」（落在被右键文件夹下）与「重命名…」（folder.rename 全链路：物理目录 rename + 后代文件夹/子树资产路径前缀事务重写 + 未删除资产 FTS 同步 + 失败回滚；冲突 FOLDER_NAME_CONFLICT 与非法名 INVALID_FOLDER_NAME 类型化拒绝，纯大小写改名可行；回收站恢复经 trashed_from_folder_id 落回新目录）。复制/粘贴/克隆/移动/删除待澄清队列 #5/#7 裁决，不在本增量。
- 验证：typecheck/lint、unit 398 passed；worker folder-rename 10/10 + asset-rename 8/8；E2E 新文件 4/4、修复后复跑 18/18（folder-context-menu/asset-rename/context-menu/shell-navigation）；`test:e2e` 清单补挂 folder-context-menu 与上一增量遗漏的 asset-rename。
- 交叉审查（1 Standards 深审 + 1 Spec 深审 + 4 广度）：0 HARD 安全项；纪律 #8（App.tsx 内联）已抽 `useFolderActions` hook、文案双真源已并入共享表、父名提示重复已撤销、取消路径陈旧 parentId 已清、maxLength 对齐 80；回滚分支/崩溃窗口按纪律记未验证。
- **Computer Use 未执行**（当前环境无桌面控制能力）：MENU-016/MENU-017 进入待人类验收，截图证据移交人工 QA。
- 详见 `docs/internal/development/0017-folder-context-menu-and-rename-development-log.md`。

## 2026-07-17 0017 第二增量：资产文件重命名与侧栏标签枚举移除

- REQ-MENU-002 重命名落地：asset.renameFile 全链路（protocol/preload/main/worker），扩展名保留、非法名（含 Windows 禁用字符 `<>:"|?*`，审查修正）与同名冲突类型化拒绝、missing/trashed/offline 拒绝、同名 no-op、FTS 事务内同步；单资产菜单新增「重命名…」，对话框保留扩展名、内联中文错误、选择保持。
- REQ-TAG-001 修订（2026-07-19）：侧栏仍不枚举全部标签；改为侧栏「标签管理」入口 → 中间全页 CRUD（`Serpent-mqp`）。
- 验证：typecheck/lint、unit 395 passed；worker rename 8/8；E2E 当次全绿——asset-rename 3/3、context-menu 10/10、organization-search-trash 3/3、metadata-persistence、asset-pagination、browsing-preferences、shell-navigation（含新增 REQ-TAG-001 负向断言）。
- 交叉审查（2 深审 + 4 广度）：0 HARD；M1（Windows 禁用字符）已修并补测试；M3（缺负向断言）已补；回滚/IO 失败分支按纪律记未验证。
- **Computer Use 未执行**（当前环境无桌面控制能力）：MENU-015 进入待人类验收，截图证据移交人工 QA。
- 详见 `docs/internal/development/0017-rename-file-and-tag-nav-removal-development-log.md`。

## 2026-07-17 0017/0018 增量：可搜索标签选择器与文件操作命令

- REQ-TAG-004 落地：资产右键菜单标签操作（单资产添加、批量添加/移除）从平铺枚举改为可搜索选择器；菜单添加包含零使用标签（选择器无创建入口），移除与 Inspector 建议保持 TAG-008 排除；修复审查发现的菜单内滚动误关菜单与返回后焦点丢失。
- REQ-MENU-002 部分落地：单资产新增「在 Finder/Explorer 中显示」「复制文件路径」，全链路仿 openExternal（Main 进程 shell/clipboard），绝对路径不越界（REQ-COMMAND-003，协议单测双向注入拒绝）。
- 验证：typecheck/lint、unit 391 passed；E2E 16/17 文件当次全绿（含新选择器交互用例，context-menu 10/10）。双轴审查：Standards 通过、Spec 有条件通过（HARD-1/MEDIUM-1 已本回合修复复验）。
- **Computer Use 未执行**（当前环境无桌面控制能力）：TAG-004/TAG-005 保持不通过、待补截图证据后重新验收；SHELL-004/005/006 与 NAV-002 的 0016-A 修复已按用户指示重新进入待验收。
- **known-red 移交**：`tests/e2e/linked-folders.test.ts` 为另一 agent 未提交改动，其 `.empty-actions` 作用域下不存在「导入链接文件夹」按钮（该按钮在 `.tool-group-import` 与侧栏 secondaryAction），3/3 红；本回合未触碰该文件，修正方向已记录在开发日志。
- **2026-08-01 验收反馈跟进**：合集 inline 重命名/快捷键展示与右键二级菜单互斥已按用户反馈通过；删除通知已改为“撤销”并在恢复后刷新当前范围，无边框回撤图标也已验收通过，`Serpent-mxxc` 关闭。Windows 硬盘删除真实权限错误与删除前媒体句柄释放已获用户验收通过，`Serpent-cwor` 关闭；瀑布流已用 `git diff` 恢复原有显式列布局并获用户验收通过，`SELECT-014/015` 与 `Serpent-6b3i` 关闭。
- 详见 `docs/internal/development/0017-0018-searchable-tag-picker-and-file-commands-development-log.md`。

## 2026-07-16 新增 MVP UI/UX 与文件管理需求

- 两轮真实使用反馈已形成共享需求池：`docs/internal/implementation/mvp-ui-ux-requirements-backlog.md`；0015–0019 的暂定范围和 12 项集中澄清问题均在该文档。
- 已确认进入 MVP：应用壳与面包屑/历史、文件夹卡片与封面/计数/递归范围、完整资产和文件夹菜单、命令快捷键、中英文、亮/暗主题、标签 chip/过滤入口、Inspector 真实缩略图，以及选择和瀑布流正确性。
- 已确认产品模型变化：撤销 Label/资产显示别名，资产名称统一为真实文件名；ADR 0022、产品简报、领域模型和术语表已同步。v14 前向迁移直接丢弃预发布 Label/AI Label，并删除显式依赖 Label 的旧智能合集；其余元数据、标签关系和智能合集保留。实现与 macOS 开发态 QA 见 `5b8b8fe`。
- 自定义主题明确推迟到 MVP 后；Eagle 是信息密度和控件分组参考，不是逐像素复制目标。
- 四张用户截图已保存到 `docs/internal/前端参考/2026-07-16-*.png`，包括 Eagle 布局/过滤参考、Serpent 瀑布流空当和标签 chip 方向。
- 0015–0018 仍未全部完成；`38fa873`、`591f524`、`64521c3`、`197ea9e`、`e2d5d60` 的部分 UI/UX 实现已在当前基线，完整状态和缺口见进度同步记录。0018 的 Label 退役和 Inspector 标签入口已形成候选，批量标签选择器与标签过滤仍待实施。0019 当前候选已合流此前独立改动并补齐集成测试、真实应用检查和等比预览修复。

## 2026-07-16 0018–0019 当前候选

- Inspector 已显示真实 artifact，切换时按资产 ID 隔离元数据/AI 内容且不显示“连接中/加载中”占位；预览采用自然比例、宽度优先和最大高度约束。
- Inspector tag chip 支持直接移除、空输入建议、搜索、输入创建、鼠标立即添加和方向键/回车；零使用标签不进入建议。用户已明确反馈“标签验收了，还不错”。
- 瀑布流改为首行从左到右、后续最短列的显式列布局；稀疏三资产、多比例、多卡片尺寸和窗口宽度均有真实 Electron 断言。用户已明确反馈“瀑布流验收了，还不错”。
- Shift 框选会释放导航焦点；右键菜单按指针/键盘输入模式显示单一、克制的高亮；修改日期使用时钟图标。
- schema v14 完成 Label/AI Label/FTS Label 退役；预发布值按产品决定直接丢弃，依赖 Label 的旧智能合集删除，其他元数据与智能合集保留。
- 代码基线为 `07d2f7e`（实现提交 `5b8b8fe`，文档/证据提交 `07d2f7e`）；Computer Use 截图、双轴审查和自动化见对应开发/审查/QA 文档。Windows 与 packaged app 仍未验证。

## 2026-07-16 0019 产品正确性分支审计（已解决）

- 早期独立候选没有进入当时主线，验收链接一度失效；其功能已由当前集成实现、测试和文档在 `5b8b8fe` 统一落地，不再依赖那些孤立提交。
- CANVAS-007–009、INSPECT-001–004、MENU-013、SELECT-007 已按当前基线重新建立准确的人类验收条目；其中用户已验收 CANVAS-009 与 INSPECT-003。
- 框选集合语义现为 Shift 并集、Command/Ctrl 切换、Command/Ctrl+Shift 范围追加；Windows 真实 Ctrl 仍待平台验证。

## 2026-07-16 0014 功能收口与 0007 文件恢复安全

- 候选提交 `f1330a7` 完成框选、跨视口多选、Windows Ctrl / macOS Command 与 Shift 组合键、统一单项/批量右键菜单，并移除遮挡画布的选择态顶部操作条。
- 右键菜单显示明确选中数量；混合选择对不适用动作给出跳过说明；动作执行使用打开菜单时的选择快照，避免菜单打开后选择变化导致误操作。
- Computer Use 在真实 Serpent 中发现并修复顶部选择操作仍残留的问题；入口、缺陷和修复后三张截图已经进入 `docs/internal/qa/evidence/0014-selection-context/`。
- 0007 relink v3 使用不可变 manifest、放置回执、源身份与 SHA-256 校验；恢复不明确时保留两侧文件并记录诊断，不再凭路径猜测删除。
- 自动证据：lint、typecheck 通过；relink Worker 11/11；相关 Electron E2E 26/26。最终工具栏迁移后的完整 `verify:mainline` 尚未重跑，避免把历史全量结果误写成当前候选结果。
- **可供人类验收**：0014 中仍符合当前产品方向的选择与菜单基础行为；标签菜单 `MENU-003` 已因新信息架构撤回，准确队列见 `docs/internal/qa/human-acceptance-checklist.md`。
- **保留条件**：真实 UtilityProcess kill/restart、最终合流门禁、packaged/Windows 平台验证。

## 2026-07-14 0013 P0 查看错位热修

- 根因：绝对定位的查看器渲染在保留深层 `scrollTop` 的 `.workspace-canvas` 内部，导致查看器使用滚动内容坐标系；稳定复现的偏移量为 `10673px`，与画布当前滚动量完全一致。
- 修复：查看器移到非滚动 `.workspace` 定位上下文；进入时保存、返回时精确恢复画布滚动位置并以 `preventScroll` 恢复资产焦点。
- 自动化：相关 Electron E2E 6/6；最终 `verify:mainline` 全绿（lint、typecheck、extension、874 passed + 1 skipped、搜索性能 4/4、Electron E2E 42/42）。
- Computer Use：在真实 142 项资源库滚动至第 100 项附近后打开图片，查看页面位置与解码正常；返回后原位置和选择保持。
- **状态：P0 通过，可验收 `VIEWER-001`；完整 0013 仍未完成。**
- 详见 `docs/internal/development/0013-asset-viewer-navigation-and-gestures-development-log.md` 与 `docs/internal/qa/0013-asset-viewer-navigation-and-gestures-qa-report.md`。

## 2026-07-14 0012 实施与门禁

- 版本化画布偏好模块 `src/renderer/canvas-preferences.ts`（Zod 校验、遗留 key 迁移、存储可注入）+ App.tsx 集成（统一 state、3 字段开关 `文件名`/`文件大小`/`修改日期`、条件化 aria-label、条件化 caption）。
- 最终 `verify:mainline` 全绿：lint/typecheck/extension、798 passed + 1 skipped、search perf 4/4、Electron E2E 20/20。
- 双轴审查完成、阻断项已修（descriptor 数组、PREF_KEY import、实际卡片宽度断言、tag/collection scope）。
- **有条件通过**：macOS Computer Use 与截图门禁完成，发现并修复空 caption、工具栏逐字换行和窄窗设置裁剪；Windows 与 10 万资产帧率未验证。
- `process-lifecycle` 已用 fresh E2E profile 隔离；不存在 recent 路径的完整重启回归约 0.8 秒回到起始页，未复现交接文档推断的生产挂起。
- 详见 `docs/internal/development/0012-asset-canvas-views-and-card-display-development-log.md`、`docs/internal/reviews/0012-asset-canvas-views-and-card-display-code-review.md`、`docs/internal/qa/0012-asset-canvas-views-and-card-display-qa-report.md`、`docs/internal/implementation/0012-design-decisions-2026-07-14.md`。

## 状态校准（2026-07-14）

- 0003 的可编辑规则、复制与 linked→managed 已有实现/测试；主要剩余规格偏差与平台证据。
- 0004 已完成字段清空、输入校验、串行乐观锁、批量/递归一致性、完整重启与竞争写入 E2E，并完成 macOS Computer Use；packaged 与 Windows QA 保留条件。
- 最终主线门禁为 810 passed + 1 skipped、搜索性能 4/4、Electron E2E 22/22；E2E 默认 profile 已隔离，完整重启/单实例用例仅共享显式传入的临时 profile。
- 0005 自动化与 10 万资产热查询性能门禁已通过，剩余以 packaged/人工/Windows 证据为主。
- 0006 的本地真实队列、source/proxy 播放、Computer Use 和最终 mainline 已通过；发布仍被
  二进制来源、packaged playback 与 Windows 阻断。
- 0007 已完成 stateful relink-preview 与 v3 文件所有权恢复安全（不可变 manifest、放置回执、身份/SHA-256 校验、歧义时保留）；真实 UtilityProcess kill/restart 仍未覆盖，另待 macOS Computer Use 与 Windows 验证。
- 0009 已存在有界缩略图输入、并发限制、进度事件和任务控制 UI；真实功能缺口集中在按范围
  分析/清空入口与密钥边界决定。

## 2026-07-14 已记录的查看页面 UX 缺口

- 图片、视频及其他支持查看的资产首次打开应完整显示并尽可能撑满查看区域，不能裁剪或变形。
- 移除常驻底部缩放条；重新设计敷衍的顶部工具栏，优先探索无栏沉浸画布和左上角轻量“返回”。
- 查看页面的退出语义是“返回资产浏览”，不是“关闭”；Esc 与返回入口结果一致。
- 提高 macOS 触控板 pinch 灵敏度，统一缩放焦点，并实现成熟、低冲突的平移交互。
- 在查看页面切换文件夹、合集、标签等资产范围时，必须先返回资产浏览页面。
- 深滚动进入查看页面的错位已完成 P0 热修；其余详细范围与验收条件见 `docs/internal/implementation/0013-asset-viewer-navigation-and-gestures-vertical-slice.md`。

## 2026-07-14 0014 P1 选择模型

- 框选（marquee drag-select）：3 阶段 document-level mousedown/mousemove/mouseup + AABB box-overlap intersection（grid/masonry 一致）+ 40px 边缘自动滚动。
- 组合键模型：普通点击始终只选择目标；Ctrl/Cmd+click 增减；Shift+click 范围扩展（基于 selectionAnchorRef）；Ctrl/Cmd+Shift+click 范围追加。
- Esc 清除选择：非捕获 handler 在 `selectedAssetIds.length > 0` 且无 preview 且无 modal dialog 时清选；捕获阶段 guard（`stopPropagation`）在上下文菜单打开时阻止清选，确保第一 Esc 只关闭菜单、第二 Esc 才清选。
- 选择锚点修复：框选 mouseup 结束时设置 `selectionAnchorRef` 为第一个命中资产 ID，使后续 Shift+click 可从框选结果正确扩展。
- 死代码清理：移除未使用的 `autoScrollRaf` 变量及其 `cancelAnimationFrame` 清理分支。
- 交叉去重：`marqueeHitIdsRef` 存储 mousemove 命中结果，mouseup 复用避免重复 DOM AABB 遍历。
- 右键 mousedown 追踪：`lastMousedownButtonRef` 防止 Playwright 右击合成的 click 事件触发 re-click-deselect（真实浏览器右击不派发 click，仅 contextmenu）。
- 新增 E2E 测试 `tests/e2e/selection-marquee.test.ts`：10 项测试（5 原有 + 5 新增：框选后 Shift 扩展、选择生存视图切换/缩放、Ctrl/Cmd 增减往返、瀑布流自动滚动、上下文菜单 Escape 序贯保护）。
- 修复后验证：typecheck/lint 绿、unit 320 passed、E2E 24/24（selection-marquee 10 + context-menu 7 + organization-search-trash 3 + media-preview 2 + browsing-preferences 2）。
- 双轴审查：Standards 0 HARD 违规（medium 已修复：stale-anchor、dead-code、intersection-dedup；non-blocking follow-up：Primitive Obsession、Long Method、Windows Ctrl）。Spec 选择模型完成；测试缺口 line 21/16/20 已关闭；Windows Ctrl 已确认缺口。
- **状态更新（2026-07-16）：`f1330a7` 已移除顶部批量条、完成统一批量菜单连线与 macOS Computer Use 截图验收；现可按清单做人类功能验收。最终合流门禁与 Windows 平台验证未执行。**
- 详见 `docs/internal/development/0014-asset-selection-and-context-actions-development-log.md`、`docs/internal/reviews/0014-asset-selection-and-context-actions-code-review.md`、`docs/internal/qa/0014-asset-selection-and-context-actions-qa-report.md`。

## 2026-07-14 0014 P0 右键菜单热修

- 实现：新文件 `src/renderer/context-menu.tsx`（`ContextMenuProvider`/`useContextMenu` 单一状态控制器、`ContextMenuBackdrop` 5 套关闭监听、`ContextMenu` viewport clamp/flip、`ContextMenuItem`/`ContextMenuSection` 统一菜单项与分组）；`App.tsx` 重构（消除 3 套分散菜单实现，统一为 `useContextMenu` hook + `<ContextMenu>` 组件）；`src/renderer/styles.css` 新增统一设计 token（+110 行）。
- 可靠关闭触发器：外部点击（document capture phase）/Escape/滚动/resize/窗口 blur/范围切换（`chooseFolder`/`chooseTag`/`chooseCollection`/`chooseSmartCollection`）/菜单项执行后自动关闭。
- 新增 E2E 测试 `tests/e2e/context-menu.test.ts`：7 项测试覆盖外部点击/Escape/滚动/resize 关闭、viewport 边缘 clamp、单菜单 mutex、可访问名称与 Escape、窗口 blur、四角 viewport clamp、范围切换关闭。
- 验证通过：typecheck/lint、unit 320 passed、context-menu E2E 7/7、回归 organization-search-trash 3/3 + media-preview 2/2 + browsing-preferences 2/2。
- 双轴审查通过（0 HARD 违规，4 非阻断气味已记录为 follow-up）。死代码 `useSingleContextMenu` export 已移除。
- **有条件通过**：P0 热修完成；P1 完整切片（框选、组合键模型、移除顶部批量条、统一批量右键菜单、视觉打磨）待实施；macOS Computer Use 人工视觉 QA 与 Windows 平台验证未执行。
- 详见 `docs/internal/development/0014-asset-selection-and-context-actions-development-log.md`、`docs/internal/reviews/0014-asset-selection-and-context-actions-code-review.md`、`docs/internal/qa/0014-asset-selection-and-context-actions-qa-report.md`。

## 2026-07-14 已记录的选择与右键菜单 UX 缺口

- 资产画布增加框选；统一 Windows Ctrl / Shift 与 macOS Command / Shift 的增选、范围选择和取消选择语义。
- 移除遮挡画布的顶部多选操作条，把单项/批量动作统一到右键菜单。
- 右键菜单需要统一视觉与定位，并在外点、Esc、滚动、resize 和窗口失焦时可靠消失。
- 详细范围与验收条件见 `docs/internal/implementation/0014-asset-selection-and-context-actions-vertical-slice.md`。

## 2026-07-13 浏览与恢复收口

- 缩略图等比显示；支持媒体缺少预览时自动生成；查看页面不被生成任务阻塞。
- 客户端查看嵌入中央，支持前后切换、统一缩放和视频原生控制。
- 浏览区无分页，平铺/瀑布流连续加载；卡片尺寸可调并保留视觉锚点。
- 瀑布流顶部负溢出裁剪已修复，首尾可达加入 E2E。
- Main 保存最近资源库路径，Renderer 保存不含绝对路径的浏览范围/资产身份；完整进程重启后自动恢复与聚焦。
- 通知 5 秒、错误 10 秒自动关闭；完整诊断仍保留在持久日志。

## 仍未宣称完成

Windows 已完成一次有边界的开发态 UI/交互审计，但尚未完成 DPI、多屏、真实媒体、packaged/安装器与发布级平台 QA；0006 的首发视频格式、FFmpeg/OIIO 随包分发和 packaged-app 媒体主线仍需验证。任何“已实现”不等同于满足项目完成定义。
