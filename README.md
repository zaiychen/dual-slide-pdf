# DualSlide PDF

跨平台（macOS / Windows）双栏错位同步 PDF 阅读器。

核心阅读模式：**左右双栏始终保持 `+1` 页偏移并同步连续滚动**（如 `(1, 2) -> (1.5, 2.5) -> (2, 3)`），并在末尾允许右栏滚出空白，把最后一页移到左栏。

## 特性（Phase 1 + Phase 2）

- **单主滚动容器 + Sticky 双栏视口**：鼠标/触控板在左右任意一栏滚动都享原生惯性滚动手感，无双滚动条抖动。
- **归一化坐标对齐**：按 `(页索引, 页内百分比)` 映射左右两栏，等高文档 1:1 同步，不等高混排文档零累积漂移。
- **虚拟化 + 共享渲染缓存**：只渲染当前可视页及前后 2 页缓冲；第 `i+1` 页同时出现在左右栏时复用同一份 LRU offscreen canvas，控制内存占用。
- **全屏演示模式（Slides）**：按 `F` 或点全屏按钮进入深色背景全屏放映，工具栏自动隐藏（鼠标移到顶部唤出），`Esc` 或 `F` 退出。
- **文字选择与复制**：基于 PDF.js v4 `TextLayer` 实现精准划词复制。
- **目录大纲侧栏**：可折叠/展开嵌套章节，自动高亮当前所在章节，点击跳转至精确页内位置。
- **记忆上次阅读位置**：按 PDF 内容指纹（移动/重命名文件仍有效）保存在系统 `userData/reading-state.json`，重开时自动恢复并提示一键回到开头。
- **文档内超链接与外链**：支持内部章节/参考文献跳转（精确到页内垂直坐标），外部 `http/https/mailto` 链接通过系统默认浏览器安全打开。
- **页内搜索（`Cmd/Ctrl+F`）**：增量搜索全书（支持中英文跨行与区分大小写），在左右两栏实时高亮匹配项并定位到目标行。
- **默认适应窗口高度**：可一键切换「适高 / 适宽 / 手动缩放」。
- **顶部常驻窄条**：可点击右侧图钉切换为「鼠标移到顶部才显示」。

## 快捷键

- `Cmd/Ctrl + O`：打开 PDF
- `Cmd/Ctrl + F`：页内搜索（`Enter` / `Shift+Enter` 或 `Cmd/Ctrl+G` / `Cmd/Ctrl+Shift+G` 切换匹配，`Esc` 关闭）
- `Cmd/Ctrl + B`：显示 / 隐藏目录大纲
- `F`：进入 / 退出全屏演示模式（`Esc` 也可退出）
- `← / →` 或 `PageUp / PageDown`：按「翻页步长」翻页（默认 1 页滑动，工具栏可切 2 页）
- `Home / End`：跳到开头 / 最后一页（右栏空白）
- `Cmd/Ctrl + +/-`：放大 / 缩小
- `Cmd/Ctrl + 0`：恢复适应窗口高度

## 本地开发与打包

需要 Node.js 20+（推荐 LTS）。

```bash
npm install
npm run test:math   # 校验归一化同步与搜索算法
npm run dev         # 启动 Electron 开发模式
npm run build       # 类型检查 + 编译生产包
npm run pack:mac    # 打包 macOS .dmg
npm run pack:win    # 打包 Windows .exe
```

## GitHub Actions 自动打包（Mac + Windows）

- **日常 CI**（`.github/workflows/ci.yml`）：推送到 `main` 或发起 PR 时在 Ubuntu 上跑单测和构建校验（省下私密仓库的 macOS 计费分钟数）。
- **双端发布**（`.github/workflows/release.yml`）：推送 `v*` 标签或在 Actions 页面手动点击 **Run workflow**，会自动同时构建：
  - macOS：`arm64` + `x64` `.dmg`
  - Windows：`x64` NSIS `.exe`

发布新版本只需：

```bash
git tag v0.1.0
git push origin v0.1.0
```

完成后安装包会自动上传到 GitHub 仓库的 **Releases** 页面。
