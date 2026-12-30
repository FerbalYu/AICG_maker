# 开发约定

## 语言与技术栈

- 项目文档、任务说明和变更说明默认使用简体中文。
- 前后端均使用 TypeScript。
- React 函数组件与 Hooks；Express + sqlite3 负责后端与持久化。
- 使用 Oxlint、TypeScript 和 Node 测试作为基础质量门禁。

## 代码边界

- `src/api.ts`：前端 API 契约与请求封装。
- `server/index.ts`：路由、持久化、任务协调和媒体下载。
- `server/grok.ts`：xAI 端点、鉴权、探测和上游错误分类。
- `server/errors.ts`：结构化应用错误和安全错误文本。
- 图片与视频必须保留独立的 `type` / `kind` 语义。
- 详情续作追加到现有 generation；主页生成创建新 generation。

## UI 规则

- 控件必须符合任务语义；状态筛选使用 select，二元归档视图使用 checkbox。
- 主页面优先清晰、可扫描和高效，不堆叠装饰性卡片。
- 验收必须覆盖真实任务链路、非空数据、loading、empty、error、success 和恢复方式。
- 空状态要解释原因并给出下一步；错误信息要说明是否可重试。
- **失败与告警一律走右上角通知**（`src/notifications.ts` + `src/NotificationHost.tsx`，Ant Design Notification 语义），不要新增内联错误条：
  - 加载失败、保存/删除/归档/生成失败、以及生成后才知道的告警（如提示词格式校验、后处理未生效）用 `notify.error` / `notify.warning`；成功回执用 `notify.success`。
  - 标题写清是哪个操作失败（`reportFailure(err, { key, action: '加载历史记录' })` 会生成「加载历史记录失败」），详情放原文错误；带恢复路径的操作要配 `btn` 重试。
  - 每个调用点用稳定 `key`（如 `app:load`、`settings:error:<文案>`）做去重：重复失败原地刷新卡片，不叠一摞；`notify.error` 默认不自动关闭（`duration: 0`），其余默认 4.5s，悬停暂停计时。
  - 只有和输入控件绑定的即时校验（表单字段错误、粘贴/文件类型不符、LoRA 路径不合法）才留在原处内联显示，因为用户要一边看输入一边改。
- 复杂续作留在详情工作区，短确认才使用系统确认框。
- 输出规格（比例、分辨率、时长）以用户设置为准：源素材只填充用户未设置的项，异步探测和提交前重算都不得覆盖已设置值；视频比例用菜单里的「自动」显式交还给源素材匹配。回填只在进入某个模式的那一刻发生一次（切换源素材、进入/切换「复用原素材」或某个版本），提交前不得再按源素材或复用规格回写，否则用户在进入该模式之后改的规格会被丢掉。
- 项目只面向桌面 Web，设计与验收按桌面浏览器完成；检查工具栏、卡片徽标、提示词层和生成栏是否遮挡内容。无需手机适配或移动端验收，除非用户明确改变项目要求。

## API 与密钥

- 禁止提交 `.env` 或真实密钥。
- `XAI_API_KEY` 不得出现在任何 `VITE_` 环境变量中。
- `MINIMAX_H3_CONTEXT_API_KEY` 仅供服务端直连 MiniMax 官方 Context-IR，不得写入前端、供应源绑定、日志或生成请求元数据。
- `XAI_API_BASE_URL` 必须来自环境变量或后端供应源配置，不假设固定官方域名。
- 多供应源切换通过 `/api/providers*` 管理；完整 Key 只存服务端，接口仅返回掩码。
- 生成请求必须记录尝试，并使用幂等键防止重复提交。
- 图片/视频模型 ID 不设 allowlist，以设置页能力绑定为准；前端不硬编码模型。
- 每次生成在 `meta.upstream_request` 落库实际 `base_url + model + provider`，方便和中转站账单核对。
- OpenRouter 图片供应源使用 `https://openrouter.ai/api` 作为 Base URL，后端走 `/v1/images`；其 `b64_json/media_type` 响应必须转换为本地资源，不能假设存在可下载 URL。
- OpenAI 系图片模型（`gpt-image-*`，含 pptoken 的 `gpt-image-2`）走 OpenAI Images 合同：请求只发 `size`（由 `1k/2k/4k` + 比例算出，遵守长边 ≤3840、16 倍数、总像素 655,360–8,294,400、长宽比 ≤3:1），不发 xAI 的 `resolution`/`aspect_ratio`；**不得请求 `url` 响应**（中转站的 CDN 地址本机取不回来），必须拿内联 `b64_json`；图生图必须走官方 `multipart/form-data`（`image` 文件字段），不能用 `image: { url }`。
- 本机 z-image LoRA 使用 `loras: [{ path, strength }]`，只允许 `local-z-image` 图片绑定；前端文件选择器不能在普通浏览器取得绝对路径，不能把 `C:\\fakepath` 当作可用路径，必须显示限制并允许粘贴本机绝对路径。路径校验会去除首尾单/双引号。LoRA 只应用到模型（UNet），不应用到 CLIP。
- API/schema 变化必须同步更新 `src/api.ts`、相关文档和 `progress.md`。

## 变更与验证

- 修改前读取入口、调用点、测试和现有约定，保持变更范围最小。
- 普通改动优先运行针对性类型检查、lint 和测试；交付前运行完整门禁。
- 前端改动不能以“路由能打开”作为通过标准，必须使用真实浏览器验证可见结果和交互。
- 自动化测试不得调用真实付费生成；使用本地模拟 xAI。
- 不修改或删除与当前任务无关的用户数据和本地改动。
