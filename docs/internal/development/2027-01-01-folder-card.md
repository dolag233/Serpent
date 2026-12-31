# 资源浏览文件夹卡片

| 需求 | 实现位置 | 自动化 | 人工与平台 |
| --- | --- | --- | --- |
| 单层灰色轮廓与封面 | src/renderer/FolderCard.tsx:143，src/renderer/styles.css:13208 | tests/unit/folder-card-collage.test.tsx:61、80 | Chromium 独立渲染实际组件，检查亮暗主题、示例波形与空文件夹。未在打包应用和 Windows 验收 |
| 保留名称重命名和封面打开 | src/renderer/FolderCard.tsx:120、190 | tests/unit/folder-card-rename.test.tsx:56、59 | 交互待人类验收 |

旧版矩形底板填平了页签缺口，多处样式又给整张卡片加边框。统一普通布局和 Islands 的卡片规则，沿用 CardSurface、原封面选择逻辑和主题变量，缩略图来源不变。空文件夹用外形表达，去掉重复的小文件夹图标。

执行 `node scripts/run-vitest-with-electron.mjs run --config vitest.config.ts tests/unit/folder-card-{collage,rename}.test.tsx`，2 个文件共 8 项通过。预览素材为模拟内容。

用户反馈首版层次过多、配色不合适，撤回蓝色叠层方案。改为单个中性灰轮廓，去除夹页、渐变和阴影，强调色仅用于交互反馈。以上两组测试复跑 8 项通过。
