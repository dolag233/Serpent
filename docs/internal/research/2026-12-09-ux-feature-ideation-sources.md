# 让 AI agent 系统性提出 UX 功能：方法论一手资料来源

> 日期：2026-12-09
> 范围：只做产品策划/设计阶段的方法论。不涉及任何实现方案，不读源码，不评价具体产品。
> 检索条件：本次会话的 `web_search` 接口不可用（返回 401），全部核实改为「直接抓取官方页面」+「arXiv 站内检索」。因此文中凡标「未核实」的，是**没抓到一手页面**，不是查过没找到——两者在下面分开标注。

## 结论

1. **发散的上限由骨架决定，不由「想得更多」决定。** 单靠一句话「帮我提 UX 改进」必然产出泛泛条目，因为模型在同一个语义邻域里采样。要成批得到具体条目，必须换骨架重新跑：形态学箱（Zwicky）、检查表（Osborn/SCAMPER）、阶段×要素矩阵（NN/g 旅程图）、模式目录（Tidwell / Saffer / 平台规范）。骨架的作用是把「想一个点子」变成「填一个格子」，格子的数量就是提案的下限。
2. **「已去重」有可操作的定义：一行提案 = 一个骨架单元。** 形态学箱天然去重（同一交叉格只填一次），Kholmatova 的 interface inventory（界面清点）则提供反向去重——先把已有等价物列全，再判断新提案是否重复。
3. **「可验收」要靠外部判据，不能靠模型自评。** 可测试语句在 WCAG 2.2 里是规范要求（success criteria 明确写成 "testable statements"）；在需求侧对应「给定–当–则」的验收判据。**模型给自己打的分不可信**，这一点在第 7 节有直接实证。
4. **LLM 同质化不是猜测，是已测量的现象，而且在恶化。** 三年跨度的模型对比显示开放任务输出多样性**统计显著下降**（Patel et al. 2026）；跨模型之间也高度趋同（Jiang et al. 2025）。这意味着「多跑几个模型取并集」比「把同一个模型问十遍」更有效——前者有实证支撑（Terwiesch et al. 2026）。
5. **最反直觉的一条：创意阶段评出来的「更新颖」不能外推到价值。** 让专家把 LLM 想法真正执行 100 小时后，LLM 想法的评分下降显著多于人类想法，多项指标排名反转（Si et al. 2025）。所以「提案排序」必须显式区分**创意阶段评分**与**落地价值**，不能只做前者。

## 1. 系统性发散与枚举方法

### 1.1 检查表式发散

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [*Applied Imagination: Principles and Procedures of Creative Problem-Solving*](https://archive.org/details/appliedimaginati00osborich) | Alex F. Osborn，1953（Scribner；1963 第 3 版；1993 由 Creative Education Foundation 重印） | 发散为什么需要**固定的提问清单**而不是自由联想；「头脑风暴」的四条纪律（延迟评判、求量、搭便车、鼓励狂想）从这里来 | **能**。它本质就是一份问题清单，逐条问即得候选条目。这是把「提 UX 功能」工程化最直接的一份母本 |
| [*Developing Imagination Through SCAMPER*](https://onlinelibrary.wiley.com/doi/abs/10.1002/j.2162-6057.1972.tb00929.x)（SCAMPER 七问的正式出处；概览见 [Wikipedia 条目](https://en.wikipedia.org/wiki/SCAMPER)） | Bob Eberle，1972（*Journal of Creative Behavior* 6(3), 199–203）；源自 Osborn 的清单 | 七个动词（Substitute / Combine / Adjust / Modify / Put to other uses / Eliminate / Reverse）如何把「改进」拆成七个互不重叠的方向 | **能**，而且是本清单里性价比最高的一组镜头：七个动词 × N 个现有功能 = 7N 个格子。注意 SCAMPER 是 Eberle 对 Osborn 的再加工，不是 Osborn 原文 |

> 核实说明：SCAMPER 的 1972 年文献条目经 Wikipedia 参考文献转引，**未直接打开 Wiley 页面**；Osborn 原书的书目信息取自 archive.org 的扫描本记录，可信。

### 1.2 形态学分析（矩阵穷举）

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [*Discovery, Invention, Research through the Morphological Approach*](https://archive.org/details/discoveryinventi0000zwic) | Fritz Zwicky，1969（出版社未在本次记录中核实） | 如何把一个问题分解成若干**独立参数**，每个参数列出所有取值，再用交叉组合穷举出未被考虑过的解；这是「不重不漏」的形式化来源 | **能**，且是本文最推荐的主骨架。把「角色 × 任务阶段 × 系统状态」做成三轴表，交叉格就是提案的最小单元，天然去重 |
| [*New Methods of Thought and Procedure*](https://archive.org/details/newmethodsofthou0000symp)（Zwicky 与 A. G. Wilson 编） | 1967（会议论文集） | 形态学方法在跨学科问题上的原始表述与应用范例 | **部分**。偏方法论论述，需要自己翻译成三轴表；适合作为 1969 年那本的背景，不必单读 |

### 1.3 骨架：角色–场景–阶段矩阵

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [Journey Mapping 101](https://www.nngroup.com/articles/journey-mapping-101/) | Nielsen Norman Group（页面更新于 2026-11-13） | 旅程图的 5 个必备成分：actor / scenario 与期望 / journey phases / actions–mindsets–emotions / opportunities。并明确区分体验图、服务蓝图、user flow、user-story map 四种易混图 | **能**，而且现成可用。5 个成分 × 每个成分的取值 = 枚举骨架；`opportunities` 一项本身就是「提案槽位」。该文 2026 版新增的「AI and Journey Mapping」一节还直接写了用 AI 生成 *how might we* 问题与候选方案，以及「AI 输出只能当起点、要区分研究证据与假设」的告诫 |

> **未核实项**：任务分析（task analysis / HTA，通常追溯到 Annett & Duncan 1967）与 Cooper 式「persona–goal–scenario」三元组的原始出处，本次**未取得一手页面**。上表的 NN/g 旅程图用 actor / scenario / phases 覆盖了同一枚举功能，但没有替代这两者的原始定义。

### 1.4 负向/反面枚举

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [Performing a Project Premortem](https://hbr.org/2007/09/performing-a-project-premortem) | Gary Klein，*Harvard Business Review*，2007 年 9 月 | 为什么「事前验尸」（假设项目已经失败，再解释原因）比风险登记表更能逼出真实担忧；核心是让持保留意见的人安全发言 | **能**。把它改成「假设这个功能上线 6 个月后被用户弃用，列出三个原因」，就得到一组**预防型**提案。注意：HBR 正文有付费墙，本次只取到摘要段落，**未读到完整方法步骤** |
| [10 Usability Heuristics #5: Error Prevention](https://www.nngroup.com/articles/ten-usability-heuristics/) | Jakob Nielsen，1994 | 「什么会让用户放弃」的一个可操作切面：slip（无意识失误）与 mistake（心智模型错配）两类错误，分别对应不同的预防设计 | **能**。见第 3 节同一条目的完整说明 |

### 1.5 方法百科（ideation / 概念生成类）

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [*Universal Methods of Design*](https://archive.org/details/universalmethods0000mart) | Bella Martin & Bruce Hanington，2012（Rockport） | 100 种研究/构思/设计方法各一页，含「何时用、产出什么」。可作为方法选择的索引表 | **部分**。它是目录不是提问器——价值在于让你知道还有哪些**没被用过的发散通道**（如 collaging、forced association），但每种方法仍需自己改写成镜头。注意作者顺序：2012 年初版是 Martin & Hanington 合著，通行说法常只提 Hanington |

## 2. 产品发现与需求真伪

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [*Continuous Discovery Habits*](https://www.producttalk.org/continuous-discovery-habits/) | Teresa Torres，2021（Product Talk，2021-05-19 发布） | 怎么保证提案挂在**真实机会**上：从 outcome 出发 → 访谈发现 opportunities → 用机会解决方案树（Opportunity Solution Tree）把机会、方案、假设实验分层挂起来 | **能**。最强的一条镜头是「这条提案挂在哪个已观察到的机会上？拿不出访谈证据就标为假设」。它同时也是**去重**工具：同一个机会下挂太多方案，说明在重复解同一题 |
| [*INSPIRED: How to Create Tech Products Customers Love*](https://www.svpg.com/books/inspired-how-to-create-tech-products-customers-love-2nd-edition/)（第 2 版） | Marty Cagan，Silicon Valley Product Group（第 2 版年份未在页面正文核实） | 产品发现与交付的分工；为什么「功能清单」不是产品；如何区分有价值/可用/可行 | **部分**。偏组织与角色层面，直接提问力弱；但提供了「这个提案解决的是价值、可用还是可行性问题」这条分类镜头 |
| [*Competing Against Luck: The Story of Innovation and Customer Choice*](https://archive.org/details/competingagainst0000chri) | Clayton M. Christensen 等，2016（HarperBusiness） | JTBD 的核心主张：用户「雇用」产品来完成某个进展（progress），而不是购买功能属性 | **能**。「用户此刻想完成的进展是什么？现有哪些替代方案（包括「什么都不做」）在被雇用？」这条镜头能把「加个按钮」类提案筛掉 |
| [*The Mom Test*](https://www.momtestbook.com/) | Rob Fitzpatrick（出版年未在页面核实，通行引用为 2013） | 为什么用户会礼貌性说谎；怎样问才拿到真实数据——问过去的具体行为，不问未来的意愿 | **能**，而且是**验证环节**的关键镜头：「用户上一次遇到这个问题时实际做了什么？」任何以「用户说他会用」为依据的提案都该被打回 |
| Kano 模型原始论文（「魅力的品質と当たり前品質」，*品質* 14 卷） | 狩野紀昭・榛沢伸夫・高橋文夫・辻正明，1984（[J-STAGE 该刊 1984 年卷](https://www.jstage.jst.go.jp/browse/quality/14/0/_contents/-char/ja)） | 把需求分成基本型（缺失即不满，具备也无感）/ 期望型（越多越满意）/ 兴奋型（缺失无感，具备惊喜），以及反向/无差异型 | **能**。镜头：「这条属于哪一型？基本型缺失是 bug 不是 feature，不许排在功能提案里」。**核实程度**：该刊 1984 年卷在 J-STAGE 上确证存在，但**具体文章页与页码未核实**，年份与卷号按通行引用给出 |

> **未核实项**：Bob Moesta 的 JTBD 方法（switch interview / forces diagram）本次**未取得一手来源**。上面 Christensen 一条覆盖了 JTBD 的主张，但没有覆盖 Moesta 的访谈操作规程。

## 3. 「应该想到什么」的清单来源

### 3.1 可用性启发式与模式目录

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [10 Usability Heuristics for User Interface Design](https://www.nngroup.com/articles/ten-usability-heuristics/) | Jakob Nielsen，1994-04-24（2020 年更新措辞） | 十条交互设计经验法则的原文与释义：状态可见 / 贴合真实世界 / 用户控制与自由 / 一致性与标准 / 错误预防 / 识别优于回忆 / 灵活与高效 / 美学与极简 / 帮助识别诊断并从错误恢复 / 帮助与文档 | **能**，是本文第二推荐的主骨架。每一条都能直接改写成一句可判定的提问（见第 8 节）。页面明确说十条自 1994 年**未变**，并给出 Molich & Nielsen 1990、Nielsen 1994a/1994b 的出处 |
| [*Designing Interfaces: Patterns for Effective Interaction Design*](https://archive.org/details/designinginterfa00tidw)（2005 初版；[2011 第 2 版](https://archive.org/details/designinginterfa0000tidw_r7u8)） | Jenifer Tidwell，O'Reilly | 按「用户要做什么」组织的界面模式目录（导航、列表、表单、搜索、社交等），每种模式给适用条件与取舍 | **能**。这是「想到具体控件级方案」的词典：先定位用户意图类别，再在该类别下逐个模式问「这里该用哪个」。注意本次核实的是 2005/2011 版，**第 3 版（2020）未核实** |
| [Dan Saffer 作者页](https://www.odannyboy.com/)（*Microinteractions*，2013） | Dan Saffer | 微交互的四段结构：trigger（触发）/ rules（规则）/ feedback（反馈）/ loops & modes（循环与模式） | **能**，但**核实程度有限**：作者页确证该书 2013 年存在，四段结构按通行引用给出，**本次未读到原书或出版社页面**（O'Reilly 页面返回 403）。作为一种「把每个小交互拆成四问」的镜头，它是最细粒度的一档 |

### 3.2 认知与心理规律

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [*100 Things Every Designer Needs to Know About People*](https://archive.org/details/100thingseveryde0000wein) | Susan Weinschenk，2011（New Riders；2020 年第 2 版） | 100 条关于注意力、记忆、动机、决策的心理学结论，用于解释「为什么这个设计让人卡住」 | **部分**。它是解释器不是生成器——更适合给已有提案找依据，或反过来问「这条规则在我们界面的哪一处被违反了」 |
| [Laws of UX](https://lawsofux.com/)（官方站；同名书 *Laws of UX*，O'Reilly，年份未核实） | Jon Yablonski | 一份可逐条检索的 UX 定律索引：Fitts、Hick、Miller、Doherty Threshold、Jakob's Law、Tesler's Law、Peak-End Rule、Von Restorff、Choice Overload、Paradox of the Active User、Serial Position、Goal-Gradient 等 | **能**，性价比很高。每条定律都能反向生成一个具体问题（「高频目标够大够近吗」「一次呈现是否超过 7±2」「反馈是否在 400ms 内」）。官方站逐条给了定义，可直接引用 |

### 3.3 平台官方规范

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/) | Apple（持续更新，本次抓取时含 Liquid Glass 材质） | 六层结构：Getting started / Foundations / Components / Patterns / Inputs / Technologies。每层下有具体条目（如 layout、materials、typography、gestures、pointing devices） | **能**。按「平台已定义了什么」逐项对照，缺一项就是一条提案。对桌面应用尤其要看 Inputs 与 Patterns 两层 |
| [Fluent 2 Design System](https://fluent2.microsoft.design/) | Microsoft | Windows 侧的对应规范：设计语言、组件、无障碍与平台行为 | **能**，用法同 Apple HIG。本次只取到首页（正文被截断），**具体条目页未逐条核实** |
| [Material Design 3](https://m3.material.io/) | Google | 组件、颜色、字体、动效、形状体系；当前主线是 M3 Expressive（情绪化 UX），且 2026 年转为 Compose 优先 | **能**。组件清单本身就是一份「控件级提案候选表」。注意它不是桌面应用的最佳基线，取用时要有取舍 |
| [WCAG 2.2（W3C Recommendation, 2024-12-12）](https://www.w3.org/TR/WCAG22/) | W3C / AG WG | 四原则（可感知、可操作、可理解、健壮）→ 13 条 guideline → 可测试的 success criteria（A/AA/AAA 三级） | **能**，而且是**「可验收」的范本**：规范明确说 success criteria 写成 "testable statements"。例如 2.5.8 Target Size (Minimum)、2.4.7 Focus Visible、3.3.1/3.3.3 错误识别与建议、4.1.3 Status Messages，每条都能直接变成验收判据 |
| [WAI-ARIA Authoring Practices Guide (APG)](https://www.w3.org/WAI/ARIA/apg/) | W3C WAI | 每种常见控件（对话框、树、菜单、combobox、grid…）的 role/state 与**键盘契约**，附可运行示例 | **能**。镜头：「这个自定义控件对应 APG 的哪个 pattern？键盘上该怎么走？」它能一次性生成大量具体、可测的无障碍提案 |

### 3.4 一致性与系统化

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [*Atomic Design*](https://atomicdesign.bradfrost.com/) | Brad Frost（2016；archive.org 记录） | 把界面拆成 atoms / molecules / organisms / templates / pages 的层级，用层级判断「这个新东西该放在哪一层、是否已有同类」 | **能**。作为**去重**镜头：「这个控件在 atoms 层是否已存在？不存在才允许新建」 |
| [*Design Systems*](https://www.smashingmagazine.com/design-systems-book/) | Alla Kholmatova，2017-10-10（Smashing Magazine，288 页） | 功能模式（functional patterns）与感知模式（perceptual patterns）之分；interface inventory / interface audit 的具体做法；书里明确列出「如何消除重复与不一致」 | **能**，且是**去重环节最实用的一份**。先做一次界面清点把已有等价物列全，再判断新提案是不是重复；「先复用后新建」由此有据可依 |

## 4. 单人/小团队可执行

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [*The User Experience Team of One*（第 2 版）](https://rosenfeldmedia.com/books/the-user-experience-team-of-one-second-edition/) | Leah Buley & Joe Natoli，2024 年 8 月（Rosenfeld Media，ISBN 978-1-959029-95-3） | 一个人做 UX 时如何取舍：25 种方法各自标注「解决什么问题、平均耗时、何时用」；每章末尾给「如果只能做一件事」的建议 | **部分**。它不给提问模板，但给**筛选标准**：单人项目里哪些方法值得做。很适合用来给提案加「耗时」维度。注意第 2 版已改为 Buley 与 Natoli 合著 |
| *Just Enough Research* | Erika Hall（A Book Apart） | 小团队做多少研究才够、哪些研究可以不做 | **未核实**：本次未取得官方页面，**不给链接**。需要时另行核实 |

## 5. 文案与专项体验

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) | Nielsen Norman Group，2023-05-15 | 错误提示的三组准则：**可见性**（贴近错误源、冗余且无障碍的指示、按影响分级、不要过早报错）/ **沟通**（人话、精确描述、给建设性建议、正向语气不指责用户）/ **效率**（预防可能的失误、保留用户已输入内容、降低修正成本、简短解释系统如何工作）；另加一条「灾难性失败时用意外性缓解」 | **能**，是本文最可直接落地的清单之一。几乎每条都能变成一句验收判据（「输入非法后原内容是否保留」「是否给一键修正」） |
| [Microcopy: The Complete Guide](https://www.microcopybook.com/) | Kinneret Yifrah | 界面文案的分类与写法（按钮、空状态、错误、引导、加载） | **部分**。站点可达但**正文未取到**，分类体系按通行引用给出。作为镜头用它的类别表可以，但不引用具体页码 |
| *Content Design* | Sarah Winters（Content Design London） | 从「用户问题」而非「组织语言」出发组织内容 | **未核实**：本次未取得官方页面，**不给链接** |
| *Calm Technology* | Amber Case（O'Reilly） | 技术应该在注意力的边缘而非中心；通知与状态的克制原则 | **未核实**：本次未取得官方页面，**不给链接** |

## 6. 优先级与提案写法

| 资料 | 作者 / 年 | 能回答什么问题 | 能否变成提问镜头 |
| --- | --- | --- | --- |
| [RICE: Simple prioritization for product managers](https://www.intercom.com/blog/rice-simple-prioritization-for-product-managers/) | Intercom 博客（页面标注 2018-01-05；通行归为 Sean McBride，正文未显示署名） | 四因子打分：Reach（人数/周期）× Impact（3/2/1/0.5/0.25）× Confidence（100%/80%/50%）÷ Effort（人月）。并明确说分数不是硬规则，依赖关系与「入场券」功能可以打乱顺序 | **能**。可直接作为排序步骤的公式。原文还强调：置信度低于「moonshot」的条目应先去验证而不是开发 |
| [What is MoSCoW Prioritization?](https://www.agilebusiness.org/resource/what-is-moscow-prioritization/) | Agile Business Consortium（DSDM 官方） | Must / Should / Could / Won't 的判定规则：Must 用「不做就取消项目吗」来问；DSDM 建议 Must 工作量不超过 60%、Could 约 20% 作为缓冲 | **能**。「如果这个版本不做它会发生什么」是最锋利的一条排序镜头。**注意**：通行说法把 MoSCoW 归给 Dai Clegg 于 1994 年在 Oracle 提出，**该归属未在本页核实** |
| 影响–成本矩阵（impact/effort 2×2） | — | 按影响与成本两轴把提案分四象限 | **未找到一手出处**。它被大量二手文章引用，但本次没有找到可称为「原始来源」的文献。可当作 RICE 的简化版使用，但**不要声称有权威出处**。若需要可引用的双轴方法，用 Gojko Adzic 的 *Impact Mapping*（本次亦未核实链接） |
| [Validating Multi-Model AI-Generated Acceptance Criteria in Requirements Engineering](https://arxiv.org/abs/2611.32374) | Abbasi, Ihantola, Mikkonen, Mäkitalo，2026（VeriFAI 2026 / Springer LNCS 录用） | 用多个模型生成验收判据并做验证 | **未能给结论**：只核实到标题与录用信息，**摘要未取到**，因此不能引用其发现。放在这里只为标记「这一方向已有工作」 |
| [Behaviour Driven Development Scenario Generation with Large Language Models](https://arxiv.org/abs/2603.04729) | Rathnayake, Shahin, Abaei，2026 | 用 LLM 生成 BDD 场景（即「给定–当–则」结构化验收语句） | **未能给结论**：同上，只核实到标题。**「给定–当–则」的形式本身是 BDD 的既有做法，本次未核实 Dan North 的原始文章链接** |

> 关于「如何写可验收的功能提案」：本次**没有找到**一份专门讲「UX 功能提案的验收判据写法」的一手规范。最接近的两个可引用锚点是 WCAG 2.2 把 success criteria 定义为可测试语句，以及 BDD 的给定–当–则结构。这两者都来自工程/无障碍侧，把「像素级外观」「主观手感」类提案写成可验收判据，仍需要自己补一层定义——这是本调研的一个真实缺口。

## 7. LLM 用于创意与需求生成的实证研究（2024–2026）

以下八篇**均已读到摘要原文**（arXiv abs 页或 arXiv API 的 summary 字段），因此可以引用其结论。

| 论文 | 年 | 它实际做了什么 | 发现了什么 / 局限 |
| --- | --- | --- | --- |
| [Can LLMs Generate Novel Research Ideas? A Large-Scale Human Study with 100+ NLP Researchers](https://arxiv.org/abs/2409.04109)（Si, Yang, Hashimoto） | 2024 | 招募 100+ 名 NLP 研究者写想法并对 LLM 与人写的想法做**盲评**；首次做专家 vs LLM ideation agent 的正面对比 | LLM 想法被评为**更新颖**（p<0.05），可行性略弱。作者同时指出两个问题：**LLM 自我评估失效**、**生成多样性不足**。并提醒专家判断新颖性本身也困难 |
| [The Ideation-Execution Gap: Execution Outcomes of LLM-Generated versus Human Research Ideas](https://arxiv.org/abs/2506.20803)（Si, Hashimoto, Yang） | 2025 | 43 名专家各花 100+ 小时**真正执行**随机分配的想法，写成 4 页短文，再盲评；对比同一想法执行前后的评分 | 执行后 LLM 想法的新颖性、兴奋度、有效性、总分**下降显著多于**人类想法（p<0.05），多项指标**排名反转**。结论：创意阶段的高分不能外推到落地价值 |
| [Homogenization Effects of Large Language Models on Human Creative Ideation](https://arxiv.org/abs/2402.01536)（Anderson, Shah, Kreminski；C&C 2024） | 2024 | 36 人对照实验，比较用 ChatGPT 与用另一种创意支持工具 | 用 ChatGPT 的人产出**更多更细**的想法，但**不同用户之间语义上更趋同**（同质化假设成立），且对想法的**责任感更低** |
| [Artificial Hivemind: The Open-Ended Homogeneity of Language Models (and Beyond)](https://arxiv.org/abs/2510.22954)（Jiang 等；NeurIPS 2025 D&B，Oral） | 2025 | 构建 Infinity-Chat：26K 条真实开放查询（含 brainstorm & ideation 等 6 大类 17 子类）+ 31,250 条人工标注（每例 25 人） | 确认双重同质：**模型内重复**与**模型间趋同**。且 LLM 评委/奖励模型在「标注者偏好差异大」的样本上校准更差——这正是创意评估最容易出错的地方 |
| [Are LLMs becoming similarly creative? Evidence from three years of models](https://arxiv.org/abs/2608.19437)（Patel, Crossman, Aggarwal, Wenger） | 2026 | 用三年跨度的模型版本回答 Infinity-Chat100 与 Alternate Uses Task，用句向量相似度度量多样性 | 输出多样性**随时间统计显著下降**，即模型在创意实质上趋于收敛。作者警告这会削弱人在人机共创中的主体性。属**初步分析**，作者自述为 preliminary |
| [AI and Its Impact on Creativity and Diversity: An Empirical Study of LLM-Generated Product Ideas](https://arxiv.org/abs/2607.27553)（Terwiesch, Meincke, Girotra, Mollick, Nave, Ulrich） | 2026 | 八项子研究，任务是给学生用的 50 美元以下**产品想法** | LLM 想法平均质量更高、进 top 10% 的概率约 7 倍；但**单个想法的更新颖性更低、整批的多样性更低**。缓解手段实证有效：**跨厂商池化**、CoT 提示、**注入异质 persona 或约束**、用广泛探索的 creative agent、以及**大幅增加候选数量**以提升覆盖。最近代模型更多样，但仍不及人类 |
| [The Spark Effect: On Engineering Creative Diversity in Multi-Agent AI Systems](https://arxiv.org/abs/2510.15568)（Doudkin, Voelker, von Borries） | 2025 | 用一组 role-inspired system prompt 造出 persona-conditioned agents（"Sparks"），在多 agent 工作流里替换统一 prompt；用校准过的 LLM-as-judge 度量 | 多样性平均 **+4.1 分（1–10）**，与人类专家差距缩到 1.0 分。作者同时报告了**评估者偏差**。注意这是白皮书，且度量本身依赖 LLM 评委 |
| [Old Ideas, Novel Problems: The Instability of LLM-Based Novelty Evaluation](https://arxiv.org/abs/2610.02022)（Sternlicht, Shahid, Jansen, Weld, Siangliulue, Hope） | 2026 | 从 OpenReview 挖出评审明确肯定/否定原创性的段落构建评测集，配 LLM 生成的同题想法，测六个新颖性评委 | 提示里加一句「评审认为其中一个是新的」就能**翻转一半以上**相同想法对的判断，成对准确率移动 **>50 点**，偶尔低于随机；检索与更长推理帮助很小；两个专门的新颖性评估器**不如最便宜的提示基线** |

**只核实到标题、未取到摘要（因此不引用其结论）**：

- [On the Limits of LLM-as-Judge for Scientific Novelty Assessment](https://arxiv.org/abs/2606.12071)（2026）
- [Who Owns Creativity and Who Does the Work? Trade-offs in LLM-Supported Research Ideation](https://arxiv.org/abs/2601.12152)（2026）
- [A Review of LLM-Assisted Ideation](https://arxiv.org/abs/2503.00946)（2025，综述——若只读一篇综述，优先核这篇）
- [ReqBrain: Task-Specific Instruction Tuning of LLMs for AI-Assisted Requirements Generation](https://arxiv.org/abs/2505.17632)（2025）
- [Exploring the Use of LLMs for Requirements Specification in an IT Consulting Company](https://arxiv.org/abs/2507.19113)（RE 2025 工业创新 track）

**关于「人机协同发散是否优于单独发散」**：本次找到的证据是**间接且分裂**的。Anderson 等（2024）显示 LLM 让**个体**产出更多但**群体**更同质；Terwiesch 等（2026）显示质量提升但单条新颖性与整批多样性下降；Si 等（2025）显示创意阶段占优但执行后反转。**没有找到**一篇直接回答「人机协同发散 vs 纯人工发散，在 UX 功能提案这种任务上的净收益」的对照研究。这个缺口应当明确承认，不要用上述论文拼接出一个结论。

## 8. 最短必读路径

只读 5 份，按顺序：

1. **Zwicky, *Discovery, Invention, Research through the Morphological Approach*（1969）** — 提供唯一的**穷举**骨架。没有它，发散只能靠语义联想，注定重复；有了它，提案数量由矩阵格数决定，且天然去重。
2. **Nielsen, [10 Usability Heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/)（1994）** — 把「体验优化」这种不可验收的话，压成十条可判定的检查项。全文一页，是整份清单里投入产出比最高的一篇。
3. **NN/g, [Journey Mapping 101](https://www.nngroup.com/articles/journey-mapping-101/)** — 现成的「角色 × 场景 × 阶段 × 行动/情绪 × 机会」矩阵，正好补齐 Zwicky 缺的**任务时序**维度；2026 版还给了 AI 生成 *how might we* 的用法与边界。
4. **Terwiesch 等, [AI and Its Impact on Creativity and Diversity](https://arxiv.org/abs/2607.27553)（2026）** — 唯一一篇同时给出「LLM 生成产品想法的强项、弱项、以及**经实证有效的缓解手段**」的论文。做这套方法之前必须知道：不设计多样性，产出必然收敛。
5. **Torres, [*Continuous Discovery Habits*](https://www.producttalk.org/continuous-discovery-habits/)（2021）** — 防止整套流程跑得很快但方向是假的。机会解决方案树同时充当**去重**与**排序**的结构。

> 如果只能再加一份：加 NN/g 的 [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/)。它是把「具体、可验收」落到文案层面的最短路径。

## 9. 可直接当提案镜头的提问清单

以下每条都是一句可直接丢给 agent 的提问，标注了出处。共 30 条。

**骨架与穷举**

1. 把「用户角色 × 任务阶段 × 系统状态」各列出 4–6 个取值，逐个交叉格问两件事：这个组合今天在界面上有任何反馈吗？被触发时界面应该显示什么、允许什么、拒绝什么？——Zwicky 形态学分析
2. 把某个已有能力「替换」成另一种输入通道（键盘 / 拖拽 / 粘贴 / 命令行 / 批量导入），体验分别变成什么？——Osborn 检查表 · SCAMPER 的 Substitute
3. 哪两个已有能力可以「合并」成一个动作，从而省掉用户一步？——SCAMPER 的 Combine
4. 把某个功能「放大」到极端情形（一次选中一万个对象）或「缩小」到极端情形（只有一个对象），分别缺什么？——SCAMPER 的 Modify/Magnify/Minify
5. 某个能力原本为场景 A 设计，场景 B 的用户会怎样「挪作他用」并因此出错？——SCAMPER 的 Put to other uses
6. 如果「删掉」界面上这个元素，用户会失去什么、又会少掉什么干扰？——SCAMPER 的 Eliminate
7. 把流程「倒过来」：先给出结果再让用户确认，是否更贴近真实任务顺序？——SCAMPER 的 Reverse/Rearrange

**时序与机会**

8. 用户在该阶段**第一次遇到空数据**时，界面是否告诉了他下一步可以做什么？——NN/g Journey Mapping 101（phases / actions）
9. 旅程情绪曲线的最低点对应哪个界面状态，那里现在有出口吗？——NN/g Journey Mapping 101（emotions）
10. 每个阶段结束时，系统是否明确告诉用户「这一步完成了」？——NN/g Journey Mapping 101（opportunities）
11. 同一个目标若改由 AI agent 代用户执行，用户在哪些时刻必须被要求批准或介入？——NN/g Journey Mapping 101（AI and Journey Mapping）
12. 这条提案挂在哪个**已观察到**的机会上？拿不出访谈证据的，一律标为假设而不是需求。——Torres 机会解决方案树
13. 用户上一次遇到这个问题时**实际做了什么**（而不是说他会做什么）？——Fitzpatrick *The Mom Test*
14. 这条提案属于基本型、期望型还是兴奋型？基本型缺失应当记为 bug，不能混进功能提案。——Kano 模型

**可判定性与无障碍**

15. 用户执行超过 3 秒的操作时，系统是否持续显示「正在做什么、还剩多少」？——NN/g 启发式 #1 状态可见
16. 界面上有没有任何一处用了产品内部术语而不是用户的语言？——NN/g 启发式 #2
17. 用户误触一个破坏性动作后，是否有 5 秒内可撤销的出口？——NN/g 启发式 #3
18. 同一件事是否在两个界面用了不同的词或不同的图标？——NN/g 启发式 #4
19. 这个操作可能造成不可逆后果吗？若是，提交前做了预检或确认吗？——NN/g 启发式 #5 错误预防
20. 用户是否需要记住上一屏的信息才能完成这一屏？——NN/g 启发式 #6 识别优于回忆
21. 熟练用户做第 100 次时，是否仍要重复同样的五步？——NN/g 启发式 #7 灵活与效率
22. 出错时，提示是否用用户的语言说明问题、并给出一条可执行的修复动作？已填内容是否保留？——NN/g 启发式 #9 + Error-Message Guidelines
23. 这个自定义控件在键盘上怎么操作？焦点顺序是什么？焦点是否可见？对应 APG 的哪个 pattern？——WCAG 2.2 的 2.1.1 / 2.4.7 + WAI-ARIA APG
24. 点击目标是否 ≥ 24×24 CSS px？——WCAG 2.2 的 2.5.8 Target Size (Minimum)
25. 状态变化（保存成功、后台任务完成）是否通过 status message 让辅助技术感知？——WCAG 2.2 的 4.1.3 Status Messages

**去重、排序与验收**

26. 这个新控件在系统里是否已有等价物？先做一次界面清点再回答，只有确认没有才允许新建。——Kholmatova *Design Systems*（interface inventory）+ Frost *Atomic Design*（atoms 层判定）
27. 假设这个功能上线六个月后被用户弃用，最可能的三个原因是什么？逐个改写成预防型验收项。——Klein 事前验尸（premortem）
28. Reach / Impact / Confidence / Effort 各是多少？置信度低于 80% 的，先排验证任务而不是开发任务。——Intercom RICE
29. 如果这个版本不做它，会发生什么？如果答案是「也没什么」，它就不是 Must。——DSDM/Agile Business Consortium MoSCoW
30. 这条提案的验收判据能否写成「给定…当…则…」？写不出来的，说明还没想清楚，退回补充。——BDD 场景结构（本次未核实 North 原文）

> 第 30 条之后还应追加一条自检，出自第 7 节的实证：**这一批提案里有多少条来自同一个提问模板？** 同模板占比过高就是同质化的直接信号（Anderson et al. 2024；Patel et al. 2026）。

## 10. 发散质量的已知风险

**风险一：同质化是可测量的，且随模型代际加重。** 不是「可能会」，而是已经测出来：三年跨度的模型在开放任务上输出多样性统计显著下降（[Patel et al. 2026](https://arxiv.org/abs/2608.19437)）；不同厂商的模型之间也高度趋同（[Jiang et al. 2025](https://arxiv.org/abs/2510.22954)）。对单人开发者的直接含义：**同一模型问十遍不等于十个方向**。

资料给出的缓解办法（按证据强度排序）：

- **跨厂商池化 + 注入异质 persona 或约束 + 扩大候选数量**——三者都有对照实验支撑，能把多样性拉近人类水平（[Terwiesch et al. 2026](https://arxiv.org/abs/2607.27553)）。其中「用几乎为零的边际成本扩大候选数量以提升想法空间覆盖」是最便宜的一条。
- **persona-conditioned agents** 有量化收益（+4.1/10），但论文同时报告评估者偏差，且度量依赖 LLM 评委（[Doudkin et al. 2025](https://arxiv.org/abs/2510.15568)）。
- **换骨架**是本文从方法论文献推出的做法（Zwicky / Osborn / Tidwell 的模式目录），**没有**直接的 LLM 对照实验支撑——这一点必须说清楚，它属于合理推断而非实证结论。

**风险二：模型自评不可信，用它来「去重/排序」会把噪声当信号。** 新颖性评委在提示里加一句暗示就能翻转一半以上判断，成对准确率移动超过 50 点，偶尔低于随机；检索和更长推理几乎不帮忙；两个专门训练的评估器还不如最便宜的提示基线（[Sternlicht et al. 2026](https://arxiv.org/abs/2610.02022)）。另一篇独立工作也指出 LLM 自我评估失效（[Si et al. 2024](https://arxiv.org/abs/2409.04109)）。含义：**去重和排序必须是结构性的（骨架单元、RICE 公式、MoSCoW 规则），不能交给模型「你觉得哪条更好」**。

**风险三：创意阶段的高分与落地价值背离。** 执行 100 小时后，LLM 想法评分下降显著多于人类想法，多项指标排名反转（[Si et al. 2025](https://arxiv.org/abs/2506.20803)）。含义：把「提案排序」拆成两段——先按机会与证据排序（Torres / Mom Test 决定真假），再按 RICE 排开发顺序；不要在创意阶段用「新颖度」当唯一排序键。

**风险四：个体感觉更爽，群体更单调，且责任感下降。** 用 ChatGPT 的人觉得自己产出更多更细，但不同人之间更趋同，对想法的责任感更低（[Anderson et al. 2024](https://arxiv.org/abs/2402.01536)）。对单人开发者的含义更微妙：没有对照组，你**感觉不到**自己在收敛。缓解办法只能是外部的——固定的骨架、固定的清点表、固定的排序公式，用流程约束替代缺失的同侪差异。

## 11. 本次调研的局限

**检索条件本身的限制。** 会话内的 `web_search` 接口不可用（HTTP 401），只能用直接抓取与 arXiv 站内检索。直接抓取无法做「查全」，因此**本节列的书目是「已知的重要来源」，不是「穷尽检索的结果」**；同类材料很可能还有遗漏。

**抓取失败或只取到部分内容的条目：**

- *The Mom Test*、*Laws of UX*（书）、*Microinteractions*：只核实到官方站点与书名/大致年份，**未读到书内正文**。Saffer 的四段结构（trigger / rules / feedback / loops & modes）按通行引用给出，O'Reilly 页面返回 403。
- Kano 1984 原始论文：只核实到《品質》1984 年卷在 J-STAGE 存在，**具体文章页与页码未核实**；文中标为「年份未核实」的部分请照此理解。
- Gary Klein 的事前验尸：HBR 有付费墙，只取到摘要段落，**方法步骤未读到**。
- Fluent 2：只取到首页，**具体规范条目未逐条核实**。
- SCAMPER 的 Eberle 1972 文献：经 Wikipedia 参考文献转引，**未直接打开 Wiley 页面**。
- *Universal Methods of Design*、*Designing Interfaces*、*100 Things*、*Applied Imagination*、*Competing Against Luck*、*Atomic Design* 的书目信息来自 archive.org 的扫描本/编目记录；**书中具体章节内容未通读**，条目描述基于这些著作的通行内容，属通识层面。

**明确没找到可靠一手来源的条目：**

- **影响–成本矩阵（impact/effort 2×2）的原始出处**：找不到可称为原始来源的文献。二手引用极多，但没有一手出处，所以本文不给出处。
- **MoSCoW 归属于 Dai Clegg / 1994 / Oracle**：DSDM 官方页面没有这样写，该归属未核实。
- **RICE 的作者署名**：页面正文未显示署名，本文只标到 Intercom 博客。
- **任务分析（HTA，Annett & Duncan 1967）与 Cooper 式 persona–goal–scenario**：未取得一手页面。本文用 NN/g 旅程图的 actor/scenario/phases 覆盖了枚举功能，但没有替代原始定义。
- **Bob Moesta 的 JTBD 访谈操作规程**：未取得一手来源，仅由 Christensen 一书覆盖 JTBD 的主张层面。
- ***Just Enough Research*（Erika Hall）、*Content Design*（Sarah Winters）、*Calm Technology*（Amber Case）、*Impact Mapping*（Gojko Adzic）、Dan North 的 BDD 原文**：均未取得可核验的官方页面，本文**故意不给链接**，以免给出失效或臆造的 URL。
- **「人机协同发散 vs 单独发散」在 UX 功能提案任务上的直接对照研究**：未找到。第 7 节的结论是由多篇间接证据拼出的判断，已在正文标注。

**凭通识补的部分（需谨慎引用）：**

- 各书「能回答什么问题」一列，对未通读书籍的条目是按该著作的通行内容概括的，不是从正文摘录。
- 「哪份资料适合当哪种镜头」的全部判断（第 1–6 节最后一列、第 9 节归类）是本次基于方法结构的推断，属于方法论建议，不是文献结论。
- 第 10 节「换骨架能缓解同质化」这一条，只有方法论文献与同质化的实证各占一半，**两者之间没有直接的因果实验**。