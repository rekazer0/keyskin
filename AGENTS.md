# 键设（KeySkin）开发约定

界面、交互、图标、动效规范以 [DESIGN.md](DESIGN.md) 为准。**按任务类型按需分段读取，禁止无脑通读整篇 `DESIGN.md`（约 115 KB）**：
- **纯非 UI 任务**（格式解析/转换、AI 引擎、Tauri/Rust 后端、单元测试、脚本）：无需读取 `DESIGN.md`，遵守下方代码规范即可。
- **UI / CSS / 交互 / 文案任务**：先读 `DESIGN.md` 顶部「章节索引」（前 25 行），只按行范围读取本次涉及的章节。

## 必须遵守

- 界面、交互、图标、动效一律按 `DESIGN.md` 执行：颜色、字号、圆角、时长只用 `src/tokens.css` 里的 token；组件用 `src/components.css` 的 `.ui-*`；图标只从 `src/icons.ts` 取。
- 不写 `!important`，不新开 CSS 文件去覆盖别的文件，不在 HTML 里写内联样式或 `<svg>`。
- 没用的代码直接删掉；不导出没人用的函数；新代码先找现有 helper 复用。
- 单个 TS 文件不超过 800 行。
- 除非用户显式点名，不要加载外部全局设计/办公/远程类 skill（`ponytail` 允许默认调用）；界面规范仍以 `DESIGN.md` 为唯一准绳。

## 检索与上下文节省

- **大文件禁止通读**：`src/components.css`、`src/style.css`、`index.html`、`src-tauri/src/lib.rs`、`CHANGELOG.md` 均超过 60 KB；修改前先按选择器/符号搜索定位行号，再只读取目标片段。
- **禁止扫描临时/生成目录**：不要搜索或读取 `.tmp/`、`.ui-baseline/`、`.ui-current/`、`src-tauri/gen/`、`src-tauri/target/`、`artifacts/`、`public/templates/`。
- **模块速查**（避免盲目枚举整个 `src/`）：
  - `src/ai-*.ts`、`src/app/ai-*.ts`：AI 设计引擎、工具、提示词、对话与会话面板
  - `src/app/`：编辑器页面状态、画布交互、检查器、导出与设置编排
  - `src/palm/`（SXI）、`src/ssf/`（搜狗）、`src/xunfei/`（讯飞）、`src/bda*.ts`（BDA）：各皮肤格式解析与转换
  - `src-tauri/src/`：桌面/移动端原生命令（文件、模型代理、OAuth、ADB）

## 验证

```bash
npm run typecheck   # 修改 TypeScript 时运行
node --test tests/<受影响模块>.test.mjs
node scripts/test-<受影响流程>.mjs  # 修改交互时运行对应专项 E2E
npm run test:ui     # 修改样式时运行，逐条确认变化都是有意的
```

每次修改按功能模块定向验证，只运行覆盖改动的单测和专项 E2E；不要默认运行 `npm test` 或 `npm run test:e2e`，它们会执行全量测试。只有用户明确要求，或改动横跨多个模块且定向测试无法覆盖集成行为时，才运行全量测试。

规范检查失败时，修改代码去符合规范，不要修改测试来放行。
