# 变更记录

本文件记录 dsh-gsv-tts 的所有版本更新。格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [5.7.0] - 2026-12-08

### 中文欢迎语与可取消的流式推理
- README 增加约 8 秒的 Edge 晓晓中文欢迎语试听
- GSV 流式推理改为有界队列：消费端断开后停止生成，并在当前推理块结束时释放引擎；常驻模式预热音色特征
- 启动时执行一次试音，声音设置显示推理设备、CUDA 状态、试音结果和缺失模型
- 播放器在实时流等待数据时显示「正在缓冲音频」
- 托管安装改为从临时目录构建 Python 包，修复 flat-layout 发现失败；PyPI 连接失败时回退清华镜像
- Python 3.10 的 ONNX Runtime 约束改为 1.23.2（1.24.3 没有 cp310 wheel）

## [5.6.0] - 2026-12-07

### 多说话人融合与解码噪声尺度
- 音色预设新增可选 `speakerMix`（`{参考音频路径: 权重}`）与 `noiseScale`；设置面板的音色行内新增「高级参数」编辑（融合按 `路径=权重` 多行文本，噪声 0–2）
- `speakerMix` 下发前过滤非法权重并归一化；`noiseScale` 仅在有值且位于 0–2 时发送
- Python `StreamRequest.noise_scale` 改为 `Optional[None]`，仅显式传入才传给引擎，避免旧请求被默认值改变；融合权重与噪声范围在服务端校验
- README 补充高级音色参数与 YAML 示例
- 市场安装的音色不再只读：安装后可直接编辑名称、参考音频、提示文本与高级参数；重新安装同一音色会覆盖修改
## [5.5.0] - 2026-11-26

- 播放器新增倍速、音量、逐句跟读与 SRT 导出。DSH 原生录音和转写会暂停自动取队列并停止播放。
- 支持 OpenAI-compatible TTS 服务，复用 PCM/WAV 解码，并开放 GSV 合成语速、后端风格指令和模型 SHA-256 清单。
- 增加助手增量逐句朗读、音频复用、DeepSeek 自动朗读预算，以及首音和取消耗时统计。
- DSH 最低版本升至 0.2.2-rc.1。朗读、下载和引擎控制经宿主认证，自动朗读队列按会话隔离。
- GSV 三种启动入口共用同一启动器。托管安装需要确认，使用独立 Python 环境、固定上游提交和仅本机监听地址。
- 合成任务固定提供方与音色，发音词典只应用一次。DeepSeek HTTP PCM 响应边收边播，并在取消时关闭上游流。
- 音频缓存按实例隔离，整段音频写完后发布，支持 Range 下载和过期清理。

## [5.4.0] - 2026-11-23

### 目录驱动（provider / 引擎目录）
- 新增 `src/catalog.ts`：provider 描述符（能力、默认音色、i18n 键、badge）与 GSV 引擎模型清单（`s1v3.ckpt` / `s2Gv2ProPlus.pth`）
- 设置面板从新增的 `/dsh-gsv-tts/provider/catalog` 渲染模式 Tab、字段与能力，不再硬编码 provider 分支；`isCloud`、Key 字段、本地区块、默认音色均由能力推导
- 服务端路由校验、`tts_list_voices` 渲染与 provider 迁移守卫统一读同一份目录；客户端保留兜底目录，服务端不可用时仍可切换
- 配置 schema 的 `provider` 联合类型改为由 `providerIds()` 生成；客户端遇到未知 provider 不再静默回落到 gsv，描述符回落也按 id 查找
- 音色合法性（`voiceIdPattern`）与默认音色移入目录：Edge / DeepSeek 的硬编码校验改为 `isValidVoiceId` / `defaultVoiceFor`

### 发音词典
- 新增 `lexicon` 配置（多行 `原词=读法`，`#`/`//` 注释）与设置面板 textarea
- 新增 `src/lexicon.ts`：长词优先、英文不区分大小写、单次替换不链式、坏行跳过
- 在文本清洗之后、分段之前统一应用：`tts_speak`、自动朗读、整段朗读与三种 provider 全部生效
- 支持按模式分节：`[edge]` / `[deepseek]` / `[gsv]`，更具体的作用域覆盖全局；未知分节后的规则跳过
- 新增 `tts_lexicon_preview` 工具与 `/dsh-gsv-tts/lexicon/preview` 路由：只做文本替换预览，不合成、不产生费用

### 可解释失败（tts_doctor）
- 新增 `tts_doctor` 工具与 `src/doctor.ts`：凭据是否配置及来源（插件设置 / Harness 凭据服务 / 环境变量）、引擎安装与运行、缺失模型、最近 10 分钟失败、音频缓存与词典规则数，并给出可执行建议（不返回密钥）
- `/speak` 失败与 `tts_speak` 工具异常都会记录最近失败，供诊断复用
- 失败记录写入临时文件，插件重载后仍可诊断；并覆盖所有合成路径（`synthesize` / `streamPcm` / 整段朗读），由 `TTSService` 统一上报
- 新增 `deep=true` 深度探活：调用免费 `GET /models` 验证凭据，不再只判断“有没有配置”
- 本地模式补充前置条件检查（Python / gsv-tts-lite / 仓库）与引擎日志末尾 12 行，均进入报告与修复建议

## [5.3.0] - 2026-11-14

### 官方语音（DeepSeek）
- 新增第三种 TTS 提供方 `deepseek`：调用 `https://api.deepseek.com/v1/tools/tts`，音色 `stella`（海星）/ `tide`（暗潮），10 种语种按文本自动识别
- 设置面板新增「官方语音（DeepSeek）」模式；**默认零填写**：通过 `ctx.get('credentials')` 按 `deepseekApiKeyEnv`（默认 `DEEPSEEK_API_KEY`）从 Harness 凭据服务复用模型鉴权那份 Key，不再要求用户重新粘贴
- 可选 `deepseekApiKey` 手填覆盖（用独立额度）；凭据服务缺失/异常时回退同名环境变量；引用名留空则完全不查凭据
- 官方接口返回完整 WAV：提供方逐段解出 16-bit PCM；短文本装 WAV 落盘，整段朗读边收边写文件（RIFF/data 长度回填），内存不随文本线性增长
- 单段合成带真实时长（按采样参数换算），进度条可用
- 「整段播放 / 下载」支持官方语音：`/speak/full` 走 `synthesizeLong`，一次落盘可 seek
- **修复切换卡顿**：设置面板切到官方语音需等约 1 秒——切换前先 `await` 音色请求，且当时健康探活是真实试合成（1–4 秒），新请求排在它后面。现改为：先本地切换（零等待），官方音色用内置列表（不发请求），Edge 音色拉取一次后缓存，健康探活改用免费 `GET /models`（实测 110–300ms，且不再计费）
- 切换时把 `defaultVoice` 与 `provider` 一并落定，避免配置快照刷新把下拉冲回旧值
- 官方语音不参与本地引擎启停与预热；无 Key 时健康检查返回明确提示，不静默失败
- **未发布**：等实机音质 / 首音延迟 / 实际扣费实测通过后再定版本号

## [5.2.0] - 2026-11-10

### Edge 在线端点
- Edge 合成迁移到 `api.msedgeservices.com`（改用 `node-edge-tts`），修复旧 `speech.platform.bing.com` 端点 403 / 握手一直挂起的问题
- Edge 音色列表仍由 `edge-tts-universal` 提供；健康检查恢复可用

### 整段播放 / 下载 + 选中朗读
- 新增「整段」按钮：按当前回复/选中文字生成完整 WAV，可拖动进度、下载；默认流式朗读不变，首音不受影响
- 新增选中文字朗读：选中对话正文后浮出「朗读选中」，走流式 `/speak`（支持 `text` 入参）
- `AudioStore` 支持 HTTP Range / HEAD，完整音频可 seek
- 本地整段音频用流式 PCM 直接写 WAV，不设 30 秒超时；长回复不会再被截断
- 整段生成支持取消（停止/关闭页面即中断）
- Edge 整段返回可用的 `duration`（24 kHz / 48 kbps CBR 按字节换算），并把 AbortSignal 传入在途分段

## [5.1.0] - 2026-11-06

### 首音性能优化（GSV 本地）
- **朗读改为流式 WAV**：引擎首块到达即开始播放，不再等整条回复全部分段合成完；长回复首音明显更快（常驻模式较快；节能模式首次需加载，较慢）
- **推理预热**：引擎启动后先跑一次极短推理，避免第一次真实请求额外等待 CUDA/惰性初始化
- **新增 `/warmup` 音色预热**：缓存 speaker/prompt 特征并跑一次短推理；插件在引擎就绪后自动预热默认音色，首次使用不再重复付特征计算
- **新增引擎启动方式 `engineMode`**：**常驻模式（性能优先）** 插件加载后自动启动并预热，**节能模式（资源优先，默认）** 不后台启动（与旧版一致）；常驻约 0.9GB 显存 + 0.5GB 内存
- **分段策略调整**：首段 ≤30 字、后续段 ≤150 字（JSON/NDJSON 回退路径），降低单段 30 秒超时风险
- **取消联动**：浏览器停止/切歌/关页时中断引擎请求，避免旧任务占用推理锁
- 引擎就绪轮询从 3 秒降到 0.5 秒，启动等待上限 90 秒提高到 120 秒
- 新增 `src/wav-stream.ts`（未知长度 WAV 头、float32→16-bit PCM）及单元测试
- 修复切换「在线 / 本地」模式时音色列表未按目标 provider 获取的问题（切到在线曾可能带入本地音色名）

## [5.0.1] - 2026-10-29

### 音色市场投稿指南
- 新增中英双语《音色市场投稿指南》：[docs/VOICE_MARKET.md](docs/VOICE_MARKET.md)，包含上传流程、音频要求、许可与授权、审核与上架、安装与常见问题，鼓励用户分享自己喜欢的音色
- README / README_EN 顶部新增「音色市场」徽章与投稿指南入口；功能亮点补充投稿链接
- npm 包新增 `docs/VOICE_MARKET.md`（随包分发）
- 仅文档变更，不涉及运行时代码

## [5.0.0] - 2026-10-26

### 适配 DSH 0.2.1-rc.2（破坏性变更）
- **运行环境**：`engines.dsh: ^0.2.1-rc.2`；peer 依赖升级到 `@deepseek-ai/dsh-tools@^0.2.1-rc.2`、`@deepseek-ai/schemastery@^3.18.5`。DSH 0.1.x 请继续使用 4.x。
- **设置服务迁移**：DSH 0.2 移除了 `ctx.settings.register()` / `settingsScope`，改为「Config Schema 推导表单」：
  - `Config` 全字段标记 `Schema.volatile()`，设置面板可即时编辑，保存后宿主**就地更新配置引用、不重载插件**；
  - 运行时统一通过 `snapshotConfig()` 解引用 volatile 配置（兼容普通对象），每次操作读取最新值；
  - 写回（provider 迁移、音色市场安装/卸载）改走 `ctx.settings.update(entryId, patch)`。
- **客户端服务迁移**：`settingsScope` → `configForms`（`ctx.configForms.get(ns)`）；设置卡片兼容 `loading` / `unavailable` 状态，不再因设置服务缺失而空白。
- **会话读取**：`/speak` 改用 `session.snapshotEvents()`（DSH 0.2 不再保证 `session.events` / `session.log`）。
- **音频地址**：`AudioStore` 改为按需读取 `ctx.webServer.getOrigin()`，避免监听绑定前 `port` 未定义导致的错误地址；无同源地址时退回同源相对路径。
- **provider 迁移**：无 `provider` 字段时按「有音色 → gsv，无音色 → edge」判定，并在 Loader 就绪后写回一次（幂等）。
- **插件清单**：`dsh.client.inject` 清理为 DSH 0.2 实际存在的包（client-modules / locale / ui-slots / ui-settings）；移除已不存在的 `dsh-client-runtime`。
- 新增单测：volatile 配置解引用、就地热更新语义、迁移判定；构建/测试与真实 DSH 0.2.1 profile 启动、设置读写、provider 热切换均通过验证。

## [4.1.0] - 2026-08-31

### Edge 音色体验优化
- 新增云端（Edge）音色试听路由 `/dsh-gsv-tts/provider/preview`：无论当前处于本地模式还是云端模式，都可直接试听云端音色（`voice` = 云端音色 id，强制走 edge 提供方），面板试听云端音色不再依赖当前 provider
- Edge 音色显示名本地化：中文音色显示官方中文名（晓晓/云希/云野/晓伊…，方言如 晓北（辽宁）/晓妮（陕西）），主流英文音色显示简写名（Aria/Guy/Emma/Sonia），其余从 FriendlyName 截短（去除 "Microsoft … Online" 前缀）
- 单测联动更新：中文/英文音色显示名断言 + FriendlyName 截短行为覆盖

## [4.0.0] - 2026-08-31

### 简单模式（Edge 云端第二 Provider）
- 双 Provider 抽象：`gsv`（本地克隆/离线专业模式）+ `edge`（微软 Edge 云端简单模式），按 `config.provider` 分发，接口 `{kind, listVoices, stream, health}`
- **迁移守卫**：老用户（settings 无 provider 字段）保持 `gsv`、声音不变；全新安装默认 `edge`；切换后写回持久化
- Edge 底层 `edge-tts-universal`（原生流式、token 自动刷新、错误恢复、代理），MP3 块零转码透传（`audio/mpeg`），复用 AudioStore/分段渐进播放/暂停下载
- 音色清单：`listVoices` 按精选序 + zh-CN/en 过滤生成（晓晓/云希/云野等 20+ 中文 + Aria 等英文）
- **分层健康**：库内 error-recovery/token 刷新兜底瞬时故障；`health()` = 试合成 1 秒 + 退避（≤1 次/60s，30→60→120s，成功重置）
- 设置面板：模式切换 Tab（快速体验/本地专业）+ 品质角标（🌐 云端 / 🖥️ 本地·离线）+ 音色下拉按 provider 换源 + 云端健康行与降级引导
- 新增路由 `/provider/voices` `/provider/health`；`tts_speak`/`tts_list_voices` 按 provider 分发
- `quotaDaily` 配置字段（默认不限量，仅引导文案，硬计数留待 4.x）
- 单测并入 CI：迁移双分支、Edge MP3 透传、精选音色过滤、健康退避、TTSService 分发落盘

## [3.0.0] - 2026-08-30

### 音色 Registry 一键安装（P2）
- 音色市场：包内离线清单（`docs/voices.json`）或自定义远端源（`voiceRegistryUrl`，服务端拉取带 no-cache）
- 信任规则：信任 = 随插件发版内置——仅包内清单且 `trusted` 为真免确认；**任何远端清单一律两阶段确认**（即便自报 trusted），阶段 1 不下载任何字节
- 三工具 `tts_voice_registry` / `tts_voice_install` / `tts_voice_remove` + 同源 HTTP 路由 `registry/{list,install,remove}`，共享核心
- 安装：下载 → sha256 强校验 → 大小/后缀白名单 → 原子落盘 `<installDir>/voices/<id>/` → 写回 `Config.voices`（id + source 账本），失败不留半成品、不写配置
- 只读托管：`source:'registry'` 音色在设置面板只读、仅可卸载；卸载按 id 精确匹配，自定义音色拒绝删，`defaultVoice` 悬空一并清空
- 面板新增"音色市场"卡：来源/信任徽标、试听（复用 /preview）、两阶段确认安装、卸载删除文件确认
- 单测并入 CI：清单校验、信任边界、原子写、卸载护栏、路径穿越

## [2.6.0] - 2026-08-29

### 设置面板增强（P1-3）
- 每条音色新增"试听"按钮：用固定试听文案单次合成并播放（**未保存的草稿音色也能直接试听**，便于"靠耳朵挑"）
- 新增"全部试听（循环）"：批量合成所有音色后循环播放，边听边对比，可暂停/停止；失败音色给出提示
- 面板顶栏的引擎运行状态 + 一键启停自 2.2.0 起已提供，本次无改动

## [2.5.0] - 2026-08-29

### 朗读净化补全（P0-1）
- 过滤 markdown 表格（数据行与分隔行），只读表格外的正文
- 超长文本保护：`tts_speak` 单段上限 6000 字符，朗读/自动朗读分段上限 30000 字符，超限给出友好提示
- 空文本判断与合成口径统一：清洗后为空（只有代码/链接/表格）的回复返回明确提示
- 新增单元测试（`npm test`，基于 node:test，零新增依赖）：净化器与句切分器

### 渐进分段播放（P1-1）
- 服务端新增 `TTSService.synthesizeSegments`：按句切分（中文句末标点、顿号 + 英文句点，单段 ≤ 800 字）逐段流式合成，段间 0 静音
- `/dsh-gsv-tts/speak` 返回可顺序播放的 URL 队列（`segments`），兼容旧单 URL 字段
- 前端播放器按 `<audio>` ended 事件自动续播下一段——长回复不再等整段合成完才出声

### 朗读控件（P1-2）
- 朗读按钮新增 暂停 / 继续 / 停止 三键，作用于整个分段队列（记录当前段 + 段内时间）
- 显示朗读进度（已播 / 总时长 + 段序号）
- 高亮正在朗读的那条消息（呼吸边框）

### 自动朗读打断（P0-2）
- 自动朗读改为"通知 → 前端按需合成播放"：服务端递增 seq，前端轮询感知新回复
- 新回复到来时默认打断当前朗读（barge-in）；设置中可关闭 `interruptOnNew`，朗读中跳过新回复避免叠音

## [2.3.2] - 2026-08-28

- 对齐 `@deepseek-ai/dsh-tools` peer 依赖范围（`^0.1.0-rc.6`），与 lockfile 一致
- CI：`pnpm/action-setup` 从 `packageManager` 字段读取版本
- 文档：README 补充 CI/npm 徽章与 2.3.x 变更记录

## [2.3.1] - 2026-08-28

- 补全 npm 发布元数据（`keywords`、`license`、`repository` 等）以支持插件市场收录
- 新增 GitHub Actions CI 与发布前 manifest 校验（`npm run verify`）
- 新增 `docs/PUBLISHING.md` 发布指南

## [2.3.0] - 2026-08-27

- 真流式客户端改进与引擎兼容补丁
- 补充引擎安装与语音下载指南
- 新增界面截图
- README 双语重写，明确 npm / GitHub 双通道安装

## [2.2.0] - 2026-08-26

- 声音设置面板（保存即热生效，无需重启）
- 引擎一键启停开关
- 🔊 朗读按钮（排除思考内容；引擎未启动时给出明确原因）
- 设置内帮助文档
- 音频同源短链接

## [2.1.0] - 2026-08-25

- 音频改由 DSH Web 服务同源提供（不再用巨型 data URL）
- WAV 头/时长计算修复
- `prompt_text` 留空时 ASR 兜底
- `execFileSync` 消除命令注入风险
- `py -3` 支持
- 健康检查路径探测

## [2.0.0] - 2026-08-24

- 首个正式版本：接入 GSV-TTS-Lite 本地 TTS 引擎
- 提供 `tts_speak` / `tts_list_voices` / `tts_health_check` / `tts_setup_engine` 四个工具

[2.6.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.5.0...v2.6.0
[2.5.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.3.2...v2.5.0
[2.3.2]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.3.1...v2.3.2
[2.3.1]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/TaoruiLiu19/dsh-gsv/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/TaoruiLiu19/dsh-gsv/releases/tag/v2.0.0
