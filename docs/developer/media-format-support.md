# 新增媒体格式支持指南

本文面向参与 Serpent 软件开发的开发者。把扩展名加入一个列表，只代表某个入口“看见”了它；只有导入、缩略图、查看器、过滤和相关协议都验证过，才能称为支持。

从 0.4.3 起，`.heic` 和 `.heif` 静态图片由 FFmpeg 生成缩略图和查看器图像。验证时应检查这两种输出能否解码。仅读到宽高无法证明 HEVC 解码可用。

## 1. 从共享注册表开始

先查看并修改 `src/shared/media-formats.ts`，必要时同步修改 `src/shared/audio-media.ts`：

- 图像加入 `IMAGE_EXTENSIONS` 的对应解码器集合；RAW 与普通图像不要混在错误的解码路径中。
- 视频、模型、文档加入对应注册表。
- 同一种 bitstream 的别名扩展名应共用 MIME 和解码策略。例如 JFIF 是 JPEG bitstream，`.jfif` 使用 `image/jpeg`，不是另造一种图像格式。
- 扩展名判断必须大小写不敏感；注册表函数应接收文件名和扩展名两种输入。

修改注册表后，不要在 UI 或 Worker 中再维护一份平行的硬编码扩展名列表。

## 2. 逐项检查消费者

用 `rg` 搜索旧扩展名、MIME、`endsWith`、`includes` 和格式分派点，然后按实际能力检查：

| 路径 | 重点位置 | 要确认的内容 |
| --- | --- | --- |
| 导入识别 | `src/worker/library-service.ts`、导入策略 | 文件能被识别、索引、重扫和删除；不支持或损坏时有明确结果 |
| 格式过滤 | `src/renderer/format-filter-presets.ts` | 从共享注册表生成，不遗漏新扩展名；补过滤单测 |
| 缩略图 | Worker thumbnail/媒体解码模块 | 解码器、尺寸上限、动画/多帧和损坏文件行为明确 |
| 查看器 | `src/shared/preview-policy.ts`、查看器组件 | 区分源文件直出与全分辨率派生图；不能把缩略图冒充原图 |
| MIME/协议 | `src/main/index.ts`、preload 和共享协议 | 主进程 artifact、远程资源、插件上下文使用正确 MIME，并通过运行时校验 |
| 序列帧/色彩 | sequence、image color space 相关模块 | 只有真正适用的图像格式进入序列帧和色彩管理路径 |
| 外部生态 | Eagle/Billfish、插件、远程导入 | 候选扩展名、URL MIME 和保存后的预览行为一致 |

图像格式是否能被 Chromium 原生显示只是优化条件，不是产品支持的充分条件。Chromium 不认识的容器应使用有界缩略图和独立的全分辨率解码路径。

## 3. 实现顺序

1. 判断新增的是编码格式、容器格式还是扩展名别名，记录 MIME、解码器和降级语义。
2. 更新共享注册表及其纯函数测试。
3. 逐个修正导入、Worker 解码、预览策略、格式过滤、主进程协议和插件/远程入口。
4. 若是动画、多帧、RAW、HDR 或 3D，先写清楚查看器语义：播放、首帧、帧控制、色彩空间、材质缺失等分别如何处理。
5. 更新开发者文档和人类验收清单；不要用“后端库理论上能读”代替真实证据。

`.blend` 不在产品格式表内：无可靠公开网格解析器覆盖 Blender 3–4.x，也不捆绑 Blender。文件可入库，按未知类型显示。需要预览时从 Blender 导出 glTF 或 FBX。FBX / OBJ / glTF / GLB / STL 走查看器 WebGL。

### RAW 的缩略图、查看图与色调

- 缩略图优先尝试读取有界的内嵌 JPEG，不能读取时回退 OIIO / LibRaw。该快速路径不等于全尺寸 RAW 解码，也不保证覆盖所有 RAW 容器。
- `viewer_image` 独立做全分辨率解码。RAW 当前输出质量 95 的 JPEG（`image/jpeg`），不再输出 PNG；源 RAW 不改写。读取端必须使用产物的 MIME 和文件类型，不能把 `viewer_image` 固定当作 `image/png`。
- RAW 保留解码器默认 sRGB 显示路径，不应用其他专业图像使用的 OCIO 显示变换。ARW 查看图使用 PPG 去马赛克并关闭自动增亮；能读到相机内嵌 JPEG 时，用它估计共享的明暗曲线。其他 RAW 格式不使用这套 ARW 色调匹配。
- 查看图缓存按生成器版本更新。测试须核对实际解码、全分辨率尺寸、MIME 与文件头；不能用已经显示缩略图证明 RAW 查看图完成，也不能把 ARW 的速度和明暗结果推广到所有 RAW。

### 模型透明度与显示设置

模型查看与离屏卡片预览都要保留贴图 Alpha，不能将透明区域烘成深色底。FBX 转换后的 base-color Alpha 处理位于 `src/renderer/3d-viewer/base-color-alpha.ts`，须与其他材质显示模式一并检查。「双面」选择影响材质、灰模和网格；双面与统计面板开关保存在查看器偏好中，不改写源模型。

## 4. 测试矩阵

至少准备以下 fixture，路径使用临时目录，不提交个人绝对路径或真实用户素材：

- 有效文件、扩展名大写/混合大小写、非 ASCII 路径和较长文件名；
- 损坏/截断文件，以及格式声明和内容不一致的文件；
- 透明度、动画、多帧、RAW 或 HDR 等格式特有能力（适用时）；
- 导入后缩略图可解码，查看器原图可解码；图片检查 `complete && naturalWidth > 0`，视频检查元数据和非零尺寸；
- 搜索与格式过滤、重扫、删除/恢复、远程导入和插件入口（适用时）；
- macOS 与 Windows 的 packaged app；缺少平台证据时明确写“未验证”。

最小验证命令：

```bash
npm run typecheck
npx vitest run --config vitest.config.ts tests/unit/<相关测试>.test.ts
npm run test:unit
```

只要改动资源库打开、导入、Worker、schema 或媒体存储路径，还必须运行：

```bash
npm run test:library-availability
```

跨 Renderer / preload / Main / Worker 或自定义媒体协议的改动还要运行对应 Electron E2E。每次测试结束清理本次创建且能确认归属的临时数据库、媒体、截图和导出包。

## 5. 完成标准

开发日志和验收清单按四列记录：需求条目、实现位置（`file:line`）、自动化测试（`test:line`）、人工/平台证据。任意一列缺失，只能写“部分完成”或“未验证”。

相关调研：[媒体格式支持调研](research-media-format-support.md)。

## 3D PBR 材质持久化覆盖、精灵图与自动化衍生图像块

- **3D 几何元数据与 PBR 材质覆盖管线**：`model-file-metadata.ts` 按需提取三角面数、顶点数、材质槽与外部贴图依赖（缺失贴图在 Three.js 渲染管线回退至无光照品红材质）。材质覆盖支持 `metallic-roughness` 与 `specular-glossiness` 双工作流、库内贴图资产引用或外部贴图缓存令牌（`model-material-texture-cache`）以及 `0..1` 标量参数，持久化于资源库并在变更后通过离屏渲染窗口自动刷新 3D 缩略图，同时暴露 `asset.model-materials.{get,set,reset}`。
- **精灵图（Sprite Sheet）元数据**：`asset_metadata.sprite_sheet` 存储 `{ rows, cols, frameCount, fps }`，查看器与自动化层（`AssetSummary.spriteSheet`）共享统一 Schema。
- **受控多模态衍生图读取（`asset.derivative.read`）**：由 Domain C 宿主处理器统一封装缩略图、高清解码预览图（支持 EXR 通道 `exrPlane` 与色彩空间指定）及视频/GIF 3×3 时间戳联系表的光栅缩放与编码（长边上限 `2048px`、单次负载上限 `4 MiB`）。

## Motion Photo（实况照片）

Android 阵营的实况照片（荣耀、小米、华为、三星、Google 相机及部分视频平台的导出）是**单个文件**：一张完整 JPEG 静帧，`FF D9` EOI 之后直接拼接一段完整 ISO-BMFF/MP4 视频。`<img>` 只解码 EOI 之前的静帧并忽略尾巴，因此静态缩略图与查看本就正常；Motion Photo 支持补的是"识别 + 抽出内嵌视频播放"。

- **检测（`src/shared/live-photo.ts` `findMotionPhotoTrailer`，纯字节函数）分层判定，优先采信文件自身的声明，其次才是字节结构**：
  1. **XMP 声明层**：Google Motion Photo **v1** 的 `GCamera:MicroVideoOffset`（视频字节数，从文件尾起算）与 **v2 开放规范**（`Container:Directory` 中 `Item:Semantic="MotionPhoto"` + `Mime="video/mp4"` + `Item:Length`，三星/小米/OPPO 新机型与云盘"通用实况"即此形态）。声明偏移必须落在合法 ISO-BMFF 盒头上才被采信，否则落回结构层。
  2. **JPEG 结构层**：**flush**（MP4 紧贴 EOI）与 **padded**（EOI 与 MP4 之间有厂商 offline data 区，如荣耀的 `HiHonor_OfflineData`，4 MB 窗口内精确 `ftyp` 起点 + 双盒链校验）。
  3. **BMFF 主图结构层**：HEIC/HEIF 主图走完自身盒链后，若剩余部分以视频 brand 的 `ftyp` 开头即为附加视频。
  盒链遍历支持 64 位扩展 size 与 size=0 到 EOF，视频长度裁至最后一个有效盒（≤1 KB 的厂商尾部，如三星 `CE1a1` 48 字节尾块）。EXIF/XMP 内嵌小图的 `FF D9` 误判由盒头校验排除。
- **抽取与存储**：`generateImageThumbnail` 成功路径调用 `tryExtractMotionPhotoArtifact`（`src/worker/library-service/domains/image-thumbnail-and-dimension-service.ts`，仅 JPEG 家族，整读上限 32 MB；任何失败只记诊断、不影响缩略图成功）。抽出视频写为 `video_poster` 产物（`mime=video/mp4`、`generator_version=motion-live@1;brand=…`）——借用现有 kind，**无需 schema 迁移**，并复用 `serpent://preview` 的 Range 字节流与 `assertArtifactUsage('preview')` 白名单。缩略图行 `generator_version` 追加 `;motion=live` 标记；内容替换重生成缩略图时图片分支的失效集含 `video_poster`。
- **展示**：`AssetSummary.isLivePhoto` 由 catalog 从缩略图生成器标记派生（零额外文件读），卡片以 `LIVE` 角标替代普通图片角标；`getPreviewArtifact` 返回 `liveArtifactId` → Main 映射 `asset.preview.resolved.liveUrl` → 查看器 `LivePhotoOverlay` 提供右下角 LIVE 控件（按住 ≥300 ms 播放、松开即停；点按切换常开/关），不遮挡缩放/平移/滑动。
- **不在本期**：iOS Live Photo 的 `.JPG` + `.MOV` 双文件旁挂配对；HEIC 主图需要单独的静帧解码路径（本 PR 仅 JPEG 家族触发抽取，检测器已支持 HEIC 主图形态以备后续接入）。

