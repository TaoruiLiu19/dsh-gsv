# 发布指南

本插件通过 npm 分发。`prepare` 和 `prepublishOnly` 会重新编译并校验元数据、构建产物和分发文件清单。CI 在向 master 推送及创建拉取请求时，在 Windows 和 Linux 上用 Node 24 运行构建、单测和安装测试。Linux 还会用 Node 26 复测，Node 24 任务同时核对 npm 安装包。Linux 任务会用 FFmpeg 和 FFprobe 核对 M4B 音频、章标、封面及变速导出，并验证 RF64 大文件续读。

## 离线核对安装包

安装开发依赖后，运行 `pnpm test:package`。它用系统的 `tar` 解开本次构建的安装包，在临时目录只链接已声明的运行依赖和宿主依赖，再从包入口加载服务端、客户端和音色清单。它还逐项核对产物，阻止已删除的模块、未列入清单的音频或本地文件混入安装包。此步骤不安装 DSH，也不会向语音服务发送文本。

保留并校验待交付文件时，先运行 `pnpm pack`，再运行 `node scripts/test-package.mjs <本机生成的.tgz路径>`。测试会执行包入口，仅对当前源码构建的可信文件使用。新增截图时请核对 README 中的相对路径。仅在插件运行时需要该文件时更新分发清单。

安装包保留欢迎语、《渡口》试听和音色清单。清单中《长恨歌》和 HeBang 的录音标注了“分发前需确认授权”，因此没有将这两个 MP3 打包。安装这两个音色需要联网下载，插件仍会对照清单校验 SHA-256。源码中的录音保留用于本地测试。发布时请核对音频的使用与分发授权。

## DSH 安装验收

在源码目录运行 `pnpm test:release` 会清理构建目录、重新打包并执行上述离线核对。测试随后用真实 DSH 将同一份 tarball 装到临时 Web profile，检查客户端脚本、音色设置、朗读及下载链路。测试还会重启同一个 profile，确认提供方音色、全书角色表、收听位置和已生成的音频都能恢复。默认临时安装 DSH `0.3.0-rc.1`。可设置 `DSH_TEST_VERSION` 选择其他宿主版本，也可用 `DSH_GSV_TEST_HARNESS` 指定本机 DSH 的 `lib/bin.js`。浏览器脚本的源码位于 `client/`，构建时复制到 `lib/`。

有本机 GSV、Kokoro 和 FFmpeg 时，可以在发布测试中把 EPUB 配音并导出为 M4B。设置 `DSH_GSV_TEST_M4B=1`，再用 `DSH_GSV_TEST_LIVE_LOCAL_CONFIG` 指定 JSON 文件。填写 GSV 的 `installDir`、`gsvModelManifest` 和 `voices`，填写 Kokoro 的本机 `customBaseUrl`。在 `gsvCast` 和 `customCast` 中为 `旁白`、`林乔` 和 `陆川` 配置音色。可选的 `outputDir` 保存两份 M4B 和实测记录。测试会核对章标和原 EPUB 的封面图。若同时设置 `DSH_GSV_TEST_LOCAL_NOVEL_LLAMA` 和 `DSH_GSV_TEST_LOCAL_NOVEL_MODEL`，测试还会用本机模型标注对白。

实测记录中的 `agentReplyMs` 是从提交附件到助手完成工具调用的耗时。`firstPlayableMs` 从同一次提交开始计时，到测试通过 DSH 音频路由下载并验证首段 WAV 为止。

设置 `DSH_GSV_TEST_LIVE_AUTO=1` 可直接核对本机 GSV 和 Kokoro 的自动分角，并记录从一次附件提交到首段可播的时间。再设置 `DSH_GSV_TEST_GSV_PREPARE=1` 可验证助手在读取附件时同步启动本机 GSV，并用配置的默认音色为首段旁白准备参考编码器。测量新音色的首段延迟时，可以为每轮配置同一参考音频的不同本机路径，避免复用参考特征。

托管安装会在临时构建目录应用 `scripts/gsv-lazy-featurizers.patch`，得到 `gsv-tts-lite 0.4.7+dsh.1`。参考音频编码器在实际需要提取特征时加载，之前保存的参考特征仍可复用。已有托管环境可在关闭引擎后重新运行 `tts_setup_engine` 取得这项优化。

设置 `DSH_GSV_TEST_SCENE_BENCHMARK=1` 可用同一份 554 字、三角色样稿测量首段可播和整段完成时间。测试会在 GSV 引擎关闭时提交，并验证再次提交同一份稿件能在引擎关闭时生成逐字节相同的音频。设置 `DSH_GSV_TEST_LIVE_EDGE=1` 时还会测量 Edge。配置 `outputDir` 后会保存 WAV 和含台词音频位置的 `novel-dsh-scene-benchmark.json`，供核对换角听感。角色已经标注，计时涵盖工具调用和合成。

设置 `DSH_GSV_TEST_LIVE_EDGE=1` 会将测试文本发送到 Edge 在线合成服务。测试会直接提交含「男生开口」「女生反问」的未标注原文，核对旁白和两名说话人的音色、顺序以及 WAV 数据。可将 `DSH_GSV_TEST_DIALOGUE_AUDIO` 设为本机 WAV 文件路径，保留这段样音。

验证 DSH 0.2.3-alpha.3 的账号授权时，同时将 `DSH_GSV_TEST_HARNESS` 设为该版本 `@deepseek-ai/dsh` 的 `lib/bin.js` 路径，将 `DSH_GSV_TEST_ACCOUNT_AUTH` 设为同版本 `@deepseek-ai/dsh-deepseek-auth` 的 `lib/index.js` 路径，然后运行 `pnpm test:release`。测试使用临时虚拟账号和本机模拟语音端点，覆盖两种音色的请求格式及小说导出。直接运行 `node --test tests/harness.test.mjs` 时如果缺少宿主路径，Node 会跳过这项测试。

设置 `DSH_GSV_TEST_LONG_ATTACHMENT=1` 可验证 42 章 EPUB 分批导入。测试先保存 40 章草稿，重启临时 DSH 后从第 41 章继续，并用本机测试语音端完成整书。设为 `stress` 时会使用 161 章 EPUB，还会测试一次发布全部草稿、停止整书和重试。启用 M4B 测试时会核对所有章标题，并重启 DSH 验证原下载地址的分段读取。压力测试使用 1.25 倍速导出。

设为 `DSH_GSV_TEST_LONG_ATTACHMENT=automatic` 时，测试通过一次工具调用直接标注并生成 161 章 EPUB，核对章序、角色别名和指定音色，并复测停止、重试及导出。

设置 `DSH_GSV_TEST_RF64=1` 可用小体积夹具验证超过 4 GiB 的原始音频导出。测试会核对 RF64 文件名、文件头和长度，并重启 DSH 验证原链接在 4 GiB 之后的分段读取。

本机合成验收还可设置 `DSH_GSV_TEST_LIVE_RECOVERY=1`。测试用 GSV 生成五章 Markdown 样书，在第二章播出首段后关闭临时 DSH 实例，重开后验证已完成章节、已生成音频和书签的位置，再续做剩余章节并导出 M4B。

要复现工作台的交互测试，将 `DSH_GSV_TEST_BROWSER` 设为 Chrome 或 Edge 的可执行文件路径，构建后运行 `node --test tests/narration-ui.test.mjs`。测试在临时浏览器配置中校对未署名对白，验证重复台词、创建角色、切章及下载提醒。另有两条用例模拟进度中断，检查「生成并收听」只提交一次、取消等待和浏览器阻止播放时的提示。页面请求使用本机测试数据。发布前还应使用浏览器默认播放策略实际点击并确认首段出声。

## 被插件市场发现所需的元数据

`package.json` 必须同时满足：

- `dsh.bundle.patch` 存在——这是 `dsh plugin add` 能否安装的判断依据（只声明 `dsh.client` 不能安装）。
- `keywords` 包含 `"dsh-plugin"`——基于 npm 的市场（dshbase 等）通过 `npm search dsh-plugin` 发现插件。
- `repository` / `license` / `homepage` / `bugs` 完整——部分爬虫用 `repository` 关联 npm 包与源码仓库。

## DSH 兼容性元数据

DSH 0.2 起，宿主在加载/安装插件前会读取插件清单里的 `engines.dsh`（存在时优先于 `peerDependencies` 里的 `@deepseek-ai/dsh*` 范围）判断兼容性；不满足时会禁用插件并提示升级。

- `engines.dsh` 必须覆盖当前 DSH 运行时版本（含 prerelease），当前为 `>=0.2.2-rc.1 <0.3.0-0 || ^0.3.0-rc.1`。
- `peerDependencies` 里的 `@deepseek-ai/dsh-tools` 等宿主包范围要同步到同一大版本，避免安装出错版 SDK。
- 升级宿主大版本时（例如 0.2 → 0.3），先更新这两个字段并重新验证启动，再发布新大版本插件。

## 版本发布步骤

先核对 `package.json` 中的版本号和中英文变更记录。安装 FFmpeg 与 FFprobe 后，按上面的说明启用 M4B 和 RF64 测试，在源码目录运行以下检查。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm verify
pnpm test
python -B -m unittest discover -s tests -p test_gsv_lite.py
pnpm test:release
npm pack --dry-run
```

候选版保留本地 TGZ 安装路径。发布前按源码中的 `tests/desktop-smoke.md` 在独立配置上验收 Desktop 朗读与工作台，记录实测包的版本与 SHA-256。

确认要发布候选版时，使用 `npm publish ./dsh-gsv-tts-5.9.0-rc.1.tgz --tag next`，将文件名换成已经验收的版本。用 `npm view dsh-gsv-tts dist-tags` 核对 `next`，确认 `latest` 没有变化。此后才能在 README 中推荐安装对应的预发布版本。

正式发布时去掉预发布后缀，重新打包并运行全部检查。确认后使用 `--tag latest` 发布已验收的正式包，再核对标签和 README 中的安装方式。

## 长书与运行时回归

构建后用 `node tests/benchmark-book.mjs <本地.epub>` 测量解析、角色识别、草稿写盘和重开。脚本只操作临时作品库，不合成语音。最大间隔为 5 毫秒定时器相邻回调的最大间距，RSS 是独立进程的累计峰值。使用同一文件和相同运行时进行比较。

5.9.0-beta.3 使用[古登堡计划《紅樓夢》](https://www.gutenberg.org/ebooks/24264)正文按长度重排为 1,200 份 XHTML，共 61,200 段。普通版以 p 标签排版，复杂版为每段增加 id、class、span、em 和 br。两版都要保存并重开 1,200 节。书籍和权重不随源码分发。另用 `tests/narration-epub-limits.test.mjs` 检查单文档、不同正文及重复引用三种额度。

在 Node 24.9.0 搭配 DSH 0.2.2-rc.5、Node 24.22.3 搭配 DSH 0.3.0-rc.1 分别运行安装验收。构建环境使用后者或支持的更新版本。GitHub 预览包需与 README 的下载地址、包名、实际压缩包和校验和一致。
