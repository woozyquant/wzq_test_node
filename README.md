# wzq_test_node

ComfyUI 自定义节点集合。

## wzq 素材

重启 ComfyUI 并刷新页面，在 **WZQ → 加载器 → wzq 素材** 添加节点。点击空格可多选，也可以把文件拖到对应区域。点击已有素材可替换，× 只移除引用。工作流保存的是相对路径，迁移时请同时复制 `input` 下的对应文件。

- 最多 9 张图片、10 段视频和 10 段独立音频。标准 `IMAGE`、`VIDEO`、`AUDIO` 按各自列表顺序逐项输出。空分支跳过执行，视频保留原声。
- 双击已有图片打开原图预览，点击「区域选择」后自由框选或选择比例。关闭窗口时保存，点击「清除」再关闭可恢复整图。每个图片格单独保存选区，缩略图和输出同步裁剪，原文件保持不变。
- 已安装 [WF-MAGI2](https://github.com/Work-Fisher/WF-MAGI2) 时，可将 **MAGI 素材** 同时连接到它的提示词编码和素材编码节点。单图作为首帧，多图全部作为参考。点击 `ref_1` 等编号可插入提示词，增删素材后请核对已有编号。
- MAGI 原声开关只控制参考视频的音轨。MAGI 编码时由 WF-MAGI2 检查音视频时长，每段 2–30 秒，每类合计最多 60 秒。

## 人脸肤色匹配

在 WZQ → 图像 中添加「人脸肤色匹配」，连接目标图和肤色参考图。旧工作流请移除原分割器连线并重新添加本节点。

- 自动模式使用 `ultralytics`，无需 Impact Pack。将可信来源的 `face_yolov8m-seg_60.pt` 放在 `ComfyUI/models/ultralytics/segm/` 下，刷新后选择该模型。每张图只处理置信度最高的一张脸。
- 只接一张皮肤遮罩时，该图使用遮罩与自动分割结果的交集。
- 两张皮肤遮罩都接入时，直接使用遮罩，跳过模型加载。没有权重时可选「仅使用双遮罩」。白色区域用于取样，目标遮罩还控制校色范围。

## 菜单结构

右键菜单里全部节点都在同一个 `WZQ` 顶层菜单下，按功能分为二级子菜单：

```
WZQ
├── 加载器            图像加载器、音频加载器
├── LoRA              LoRA Loader / Multi LoRA Loader / Local LoRA Gallery
├── 图像              智能尺寸、交互式裁剪画布、图像缩放、图像切块、遮罩合成、遮罩填孔
├── 尺寸与潜空间       Image Size、Size、Empty Latent、Empty Latent (Qwen)
├── 文本与工具         提示词管理器、Split SD Generation Data、Check String Empty、Batch Count、Easy Seed、Current Time
├── 工具              工作流计时器、文件夹快捷打开、Reroute（3 个变体）
├── 视频              Video Combine V2
└── MiniMax H3         Prompt、Media Input、Media Output
```

分类只在 `wzq/categories.py` 里定义一处，各节点文件统一引用，避免再次出现同库被拆到多个顶层菜单的情况。

**注意：**节点在 `NODE_CLASS_MAPPINGS` 中的注册键（例如 `mySizexxx`、`wzq_image_out`）决定工作流里保存的节点类型，
已有工作流依赖这些键，**不要修改**。菜单位置由 `CATEGORY` 决定，节点标题由 `NODE_DISPLAY_NAME_MAPPINGS` 决定，两者都可以安全调整。

## 完整节点清单

| 菜单 | 节点显示名 | 注册键 | 作用 |
| --- | --- | --- | --- |
| 加载器 | WZQ 图像加载器 | `WZQImageLoader` | 浏览/上传/排序多张图像，输出图像列表、单图与遮罩 |
| 加载器 | WZQ 音频加载器 | `WZQAudioLoader` | 音频波形预览与非破坏性裁剪、音量调整 |
| LoRA | LoRA Loader (Model Only) | `myLoraLoaderModelOnlyxxx` | 给 MODEL 加载单个 LoRA，不改 CLIP |
| LoRA | Multi LoRA Loader (Model Only) | `myMultiLoraLoaderModelOnlyxxx` | 面板中动态增删任意数量 LoRA |
| LoRA | 🖼️Local LoRA Gallery | `myLocalLoraOnlyGalleryxxx` | 本地 LoRA 图库，输出所选 LoRA 名称 |
| 图像 | Smart Image Size | `wzq_image_out` | 创建空白图 / 缩放输入图到目标百万像素 |
| 图像 | 🖼️Interactive Canvas Crop / Extend | `myWZQCanvasExtend` | 交互式裁剪或扩展画布，输出扩展/裁剪遮罩 |
| 图像 | Image Resizer | `myImageResizer` | 把 A 缩放到 B 的尺寸 |
| 图像 | Image Tile Batch | `myImageTiled` | 按网格切分图像 |
| 图像 | 🎭Mask Applier and Combiner | `MaskApplierAndCombiner` | 多图按遮罩叠加合成，支持羽化 |
| 图像 | Mask Fill Holes | `myMaskFillHoles` | 填充遮罩内部孔洞 |
| 尺寸与潜空间 | Image Size | `myImageSizexxx` | 读取图像宽高，输出原图 + 两个整数 |
| 尺寸与潜空间 | Size (Width / Height) | `mySizexxx` | 只计算宽高：比例、覆盖、放大系数、倍数对齐 |
| 尺寸与潜空间 | Empty Latent (Resolution) | `myEmptyLatentxxx` | 按预设分辨率创建空白 LATENT |
| 尺寸与潜空间 | Empty Latent (Qwen Ratio) | `myEmptyLatentQwenxxx` | 按 Qwen 预设比例创建空白 LATENT |
| 文本与工具 | Split SD Generation Data | `mySplit` | 解析 SD / A1111 参数文本 |
| 文本与工具 | Check String Empty | `myCheckStringEmptyxxx` | 判断文本是否为空 |
| 文本与工具 | Batch Count | `myBatchCount` | 读取任意批次数据的数量 |
| 文本与工具 | Easy Seed | `myEasySeedxxx` | 输出种子整数 |
| 文本与工具 | Current Time | `myCurrentTimexxx` | 输出当前时间字符串 |
| 文本与工具 | 提示词管理器 | `WZQPromptManager` | 浏览、编辑并保存 `prompts/` 分类提示词，输出当前文本 |
| 工具 | Reroute (Any) | `myReroute` | 任意类型单路中继 |
| 工具 | 文件夹快捷打开 | `WZQFolderShortcuts` | 双列自定义路径按钮，点击打开本机文件夹 |
| 工具 | WZQ 工作流计时器 | `WZQWorkflowTimer` | 无需连线，自动显示整个工作流的执行耗时 |
| 工具 | Reroute (Any ×3) | `myReroute3` | 任意类型三路中继 |
| 工具 | Reroute (Model / VAE / CLIP) | `myReroutexxx` | 模型组三路中继 |
| 视频 | Video Combine V2 (WZQ) | `WZQVideoCombineV2` | 将图像帧合成 GIF/WebP/视频，可合并音频并保留元数据 |
| MiniMax H3 | MiniMax-H3 Prompt (WZQ) | `WZQMiniMaxH3Prompt` | 富文本提示词编辑，见下文 |
| MiniMax H3 | MiniMax-H3 Media Input (WZQ) | `WZQMiniMaxH3MediaInput` | 打包图像/视频/音频素材 |
| MiniMax H3 | MiniMax-H3 Media Output (WZQ) | `WZQMiniMaxH3MediaOutput` | 拆分素材包为多路输出 |

## 工作流计时器

在 `WZQ → 工具` 中添加「WZQ 工作流计时器」，无需连线。点击生成后，任务真正开始执行时
自动计时，整个工作流完成（含保存图片或视频编码）、失败或中断时停止。排队等待时间不计入。
节点显示本次耗时、状态、开始/结束时间和上次耗时；连续排队逐次计时，切换工作流后返回可查看结果。
计时器只显示信息，不参与后端执行，也不会使缓存节点重新生成。

已完成的结果随工作流保存。实时任务关联保留在当前页面会话中，刷新页面后不恢复正在执行的计时；
连接断开时显示「待确认」，重连后尝试读取本机任务历史确认结果。

## 文件夹快捷打开

在 `WZQ → 工具` 中添加「文件夹快捷打开」。默认显示输出、输入、模型和本插件目录，
点击按钮直接打开文件夹，不需要连线或执行工作流。鼠标悬停可查看完整路径。
点击「管理路径」可添加、删除或修改按钮名称和路径，点击「保存」直接写入插件根目录
的 `folder_shortcuts.json`，所有节点共用此配置。首次加载会自动创建默认配置，不依赖工作流保存。
此 JSON 是本机用户配置，不纳入 Git 跟踪，后续更新不会覆盖；已有配置会原样保留。
也可以直接编辑 JSON 文件，再点击「重新加载 JSON」。支持绝对路径和相对路径；相对路径以
ComfyUI 基础目录（`folder_paths.base_path`，可由 `--base-directory` 指定）为准，与启动时的工作目录无关。
例如 `output`、`./models/loras`、`../素材`，其中 `.` 表示基础目录，`..` 表示上一级目录。
Windows 路径支持环境变量，如 `%USERPROFILE%\Pictures`；保存时保留原始路径，打开时解析。
文件夹必须已存在；远程访问时打开的是运行 ComfyUI 的电脑上的文件夹。

JSON 格式（Windows 路径也可用 `/`，使用 `\` 时需写成 `\\`）：

```json
{
  "items": [
    { "name": "输出", "path": "output" },
    { "name": "LoRA", "path": "./models/loras" },
    { "name": "我的素材库", "path": "D:/素材库" },
    { "name": "图片", "path": "%USERPROFILE%/Pictures" }
  ]
}
```

## 提示词管理器

节点左侧读取配置的提示词文件夹（默认是插件根目录下的 `prompts/`）：每个子文件夹会显示为分类，
其中的 `.txt`、`.md` 和 `.prompt` 文件会显示为提示词条目。单击条目会把 UTF-8
文本载入右侧编辑框；填写名称、选择按钮后的分类，可用“添加到提示词列表”保存为文件。
选中已有条目并修改名称后，可用“改名”直接重命名文件。同名文件不会静默覆盖；
保存时前端会先请求确认，改名时则会提示名称冲突。节点输出始终是右侧编辑框当前的文本。
载入、保存或改名后，点击底部状态栏显示的提示词路径，可在运行 ComfyUI 的电脑上打开该文件所在文件夹。

点击“提示词内容”标题右侧的片段图标可新增、编辑、删除并保存文本片段。在编辑框中输入完整的 `#片段名`
后，按 Enter、Tab 或点击候选即可替换为片段内容；Esc 关闭候选。片段名称不区分大小写，
不能包含空格、`@`、`#` 或用于结束匹配的中英文标点。该片段库独立保存在当前浏览器中，
供提示词管理器节点使用，与 MiniMax-H3 的片段库分开；更换浏览器或清除站点数据后不会保留。

路径配置保存在插件根目录的 `prompt_manager.json`，首次启动时会自动生成默认配置。
该文件已加入 `.gitignore`，每台电脑独立配置；仓库提供 `prompt_manager.example.json` 作为模板。
要使用绝对路径，修改本地配置后重启 ComfyUI：

```json
{
  "prompts_dir": "D:/MyPrompts"
}
```

`prompts_dir` 也支持相对路径（以插件根目录为基准）、`~` 和环境变量。
默认值为 `"prompts"`，换电脑且没有本地配置时会使用此默认值，不依赖其它电脑的盘符。
目录不存在时会自动创建；无权限、配置错误或路径指向文件时会报错，不会自动切换到其它目录。
修改路径不会自动迁移提示词，已有文件可自行复制到新目录。

默认的 `prompts/` 是本地数据目录，已从 Git 跟踪中移除并加入 `.gitignore`；已有文件会保留在本地，
后续新增、编辑的提示词默认不会进入提交。仓库仅在 `examples/prompts/` 中提供不含个人内容的示例。
首次使用可将 `examples/prompts/通用/` 复制到 `prompts/通用/`，也可以直接在 `prompts/` 下创建分类子文件夹，
再点击节点左上角的刷新按钮载入。个人内容请保存在 `prompts/`，不要写入示例目录。
自定义目录建议放在仓库外；如果放在仓库内的其它位置，也需要自行添加对应的忽略规则。
取消跟踪不会清除已有提交中的历史数据。

## wzq_image_out

用一个节点代替“分辨率选择器 / 空白图 / 缩放 / 图像尺寸获取”的常见组合。可在 `mode` 中选择：

- `创建空白图`：按画幅比例、目标百万像素和倍数对齐创建纯色图像；尺寸计算与 ComfyUI 内置 `Resolution Selector` 一致，1M 按 `1024 × 1024` 像素计算；
- `缩放输入图`：保留输入图的画幅比例，将其缩放至目标百万像素。

节点输出 `image`、`width`、`height` 和 `batch_size`。节点顶部会动态显示预估尺寸；缩放模式在无法从上游预览读取原图尺寸时，会在首次执行后改为显示实际输出尺寸。

## WZQ交互式裁剪可扩展画布

在节点内预览上游图像，通过八个控制点或直接输入宽高来裁剪/扩展画布。支持比例锁定、对齐、边界吸附、填充色、滚轮缩放和空格平移。

输出：

- `output_image`：裁剪或扩展后的图像。
- `extend_mask`：与输出图像同尺寸；新增区域为白色，原图像素为黑色。
- `image_mask`：与原图同尺寸；裁剪框覆盖到的原图区域为白色。
- `extend_data`：`left/right/top/bottom` 四边参数的 JSON 字符串。

修改或首次安装后需要重启 ComfyUI，并刷新浏览器前端资源。

## Video Combine V2 (WZQ)

从 FeiHou Toolbox 移植的 VHS 兼容视频合成节点，保留动态编码选项、节点内预览、
GIF/WebP、FFmpeg 视频、音频合并和 ComfyUI 工作流元数据。为避免与原插件冲突，
注册键为 `WZQVideoCombineV2`，预览接口使用独立的 `/wzq-vhs/*` 路由。

`frame_rate` 默认为 `24 FPS`，支持 `0.01–1000 FPS` 和三位小数步进，可直接使用 `23.976`、`29.97`、
`59.94` 等小数帧率。后端会拒绝零值、负值、NaN 和无穷值，FFmpeg 编码使用
rawvideo 输入的明确时间基，并用同一 FPS 计算音频补齐与裁切时长。GIF/WebP
会在各帧之间分摊时长取整误差，避免 `23.976 FPS` 因每帧固定取整而变成 `25 FPS`。

## MiniMax-H3 Prompt (WZQ)

从 Goohai MiniMax-H3 Integration 移植的提示词专用节点，保留：

- T2VA、I2VA、FL2VA、L2VA、Ref2VA 与 Hybrid 模式识别；
- 首尾帧、参考图像、参考视频、参考音频的上传、预览与素材标签；
- 富文本提示词编辑、素材标签校验与 API/本地视觉模型提示词优化；
- 浏览器本地代码片段管理；在提示词中输入完整的 `#片段名` 后进行精确匹配并插入，遇到空格或中英文标点时停止匹配。

代码片段窗口支持连续编辑：“保存”只保存并保持窗口打开，“保存并关闭”用于完成编辑；也可按 `Ctrl+S` 快速保存。

节点不包含 CLIP、video VAE、audio VAE、画幅或 megapixels 控件，也不创建
conditioning、latent 或 VAE 输出。输出包括 `final_prompt`（`STRING`）和可串联的
`media_out`（`WZQ_H3_MEDIA`），并可通过 `media_in` 合并上游媒体包。时长仍用于
提示词优化器理解目标视频长度；`duration_seconds` 为 `FLOAT` 输入，可连接外部浮点节点。
连接常量 Float/Primitive 节点时，面板中的时长显示会同步上游数值；动态计算型 Float
在执行时使用其实际输出值。也支持 EasyUse 的 `Set/Get` 虚拟变量链，会从 Get 按变量名
定位对应 Set，再继续读取其上游 Float。

高级选项仅显示并使用 `Strict prompt tags`。原 Integration 中的音频模式、音频重绘强度、
驱动音频序号和参考图尺寸属于 conditioning/latent 构建流程；本提示词节点不生成这些数据，
因此不再显示这些无效控件。旧工作流中的对应字段仍会保留，以免加载时发生字段错位。

配套节点：

- `MiniMax-H3 Media Input (WZQ)`：提供首尾帧、9路参考图片、3路参考视频、
  Hybrid 音频和3路参考音频输入，并打包为 `media_out`；参考视频同时支持 `VIDEO`
  和 VHS `Load Video (Upload)` 的 `IMAGE` 帧批次。将 VHS 的 `IMAGE`、`video_info`、
  `audio` 分别连接到同一编号的 `ref_video_N`、`ref_video_info_N`、`ref_video_audio_N`。
  不连接 `video_info` 时按24 FPS处理，可将 VHS 的 `force_rate` 设为24；VHS 的 `vae`
  保持不连接，以输出图像帧。
- `MiniMax-H3 Media Output (WZQ)` 可直接连接「wzq 素材」的图像 → `images`、视频 → `videos`、独立音频 → `audios`。可只接需要的类型，也可三路全接。按上传顺序分别输出到 `ref_image_1–9`、`ref_video_1–3` 和 `ref_audio_1–3`，超过上限会提示。单图也会输出到空闲的 `first_frame`。
  可选的 `media_in` 接收一个 H3 素材包，直连素材优先覆盖同编号参考槽，其余槽位保留。首个输出 `media_out` 将合并后的素材包传给 `MiniMax-H3 Prompt (WZQ)` 等节点的 `media_in`。旧版画布工作流加载时自动调整连线，直接使用旧 API JSON 时需将此节点原输出索引加 1。
  节点另拆分输出11路 `IMAGE`、
  3路兼容内置 H3 节点的24 FPS视频帧 `IMAGE`、4路 `AUDIO`，并额外保留3路
  原始 `VIDEO` 和对应的3路视频音轨 `AUDIO`；在提示词面板中裁剪过的音频会按
  所选起止时间输出实际裁剪后的 waveform。

多个 Media Input 可通过 `media_in → media_out` 依次串联。主提示词节点会合并输入包与
面板上传素材；连接 `media_in` 后会自动读取上游槽位、切换到对应素材页并显示素材卡片。
若上游加载器提供可识别的文件名则直接显示预览，运行时生成的媒体会先显示接线占位卡片。
若槽位相同，以主节点面板中的本地素材为准。

提示词优化器的本地视觉模型模式需要安装 `requirements.txt` 中的可选推理依赖。
相关移植文件的第三方许可信息见 `THIRD_PARTY_NOTICES.md`。

## wzq-pose-gallery 姿势图库

重启 ComfyUI、刷新浏览器后，在 `WZQ → 图像` 添加 `wzq-pose-gallery 姿势图库`。
点击「浏览姿势图库」，按中文名称、编号或 ID 搜索，按体系、动作和视角筛选。
支持姿势分组、逐张浏览、多视角大图及中英文参考提示词；页面沿用本地素材库的
`index.html`。在大图中点击「使用此姿势 → ComfyUI」，选择会写回节点并随工作流保存。
节点即时预览原图，运行后输出 `image`、`width`、`height`、`pose_id` 和中文 `description`。

默认直接读取 `E:\AI2027\素材库离线版带网页预览\AI姿势素材库_离线版`，不复制素材。
迁移目录时，可在启动 ComfyUI 前设置环境变量 `WZQ_POSE_GALLERY_LIBRARY`，
新目录需包含 `data/catalog.json`、`img/` 和 `thumbs/`。图库加载或图片缺失会显示具体错误。
目录按索引文件修改时间缓存，不在浏览时扫描全库文件；提示词在打开大图时按需加载。
关闭后重新打开会复用页面及筛选状态。图片按实际访问校验，缩略图缺失时使用已有原图预览。
更新素材索引后刷新浏览器即可加载新列表。
图库选择不会自动执行工作流。输出图片为原始尺寸、RGB、白底的 ComfyUI `IMAGE`。

验证：使用 ComfyUI 的 Python 执行 `python -m unittest discover -s tests -p test_pose_gallery.py -v`。
页面复用与写回测试：`node --test tests/test_pose_gallery.mjs`。
图片和数据继续使用外部素材库自身的来源与使用条款；页面改编许可见 `THIRD_PARTY_NOTICES.md`。

## wzq-clothing-gallery 服装图库

在 `WZQ → 图像` 添加 `wzq-clothing-gallery 服装图库`，点击「浏览服装图库」，
按分类、中文标签、英文关键词或编号搜索，查看大图及中英文提示词，点击「使用此服装 → ComfyUI」。
节点预览所选原图，选择随工作流保存；运行后输出 `image`、`width`、`height`、`clothing_id`、`description`。
图片保持原始尺寸，转换为 RGB 白底的 ComfyUI `IMAGE`。

默认直接读取 `E:\AI2027\素材库离线版带网页预览\AI服装素材库_离线版`。
换电脑时可设置用户环境变量 `WZQ_CLOTHING_GALLERY_LIBRARY`，指向包含 `data/catalog.json`
和 `assets/` 的图库根目录，再完全退出并重新打开 ComfyUI 及启动器。
选择页沿用本地 `index.html`，使用缓存索引、按需详情和 WebP 缩略图；关闭后复用页面及筛选状态。
修改素材索引后刷新浏览器加载新列表。

验证：`python -m unittest discover -s tests -p test_clothing_gallery.py -v`。
两种图库共用前端的回归测试：`node --test tests/test_pose_gallery.mjs`。
