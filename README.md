# AICG_maker

AICG_maker（前身 GrokMaker）是一个本地运行的 Grok 图片/视频生成与编辑工作台。前端使用 Vite + React，后端使用 Express + SQLite，所有 xAI 请求都由后端代理，完成的媒体会下载到本地 `media/` 目录并记录到历史库。

## 主要功能

- 图片生成、图片编辑、文生视频、图生视频和视频续作。
- 一条生成记录可包含多个图片/视频资源，并在详情页切换查看。
- 视频异步任务自动轮询、下载并保存到本地。
- 历史分页、提示词搜索、图片/视频与状态筛选、归档和删除。
- 本地服务、xAI 上游与存储状态分开显示。
- 独立接口配置页：供应源账号管理，以及 Chat / 图片 / 视频分能力绑定。
- 图片能力支持通过 OpenRouter Image API 接入多家生图模型（设置页提供预置）。
- AutoDL.Art MiniMax H3 专用视频适配：文生视频、首尾帧视频、多图多音频（最长 15 秒）。
- AutoDL“优化”可独立调用 MiniMax 官方 H3-Context-IR，理解多张参考图后再把增强提示词交给 AutoDL。
- 存储统计、孤立文件预览和确认清理。
- 幂等提交、生成限流、上传/下载大小限制和结构化错误反馈。

## 快速开始

```bash
npm install
cp .env.example .env
```

在 `.env` 中至少配置：

```env
XAI_API_BASE_URL=https://your-xai-base-url
XAI_API_KEY=your_xai_api_key_here

# 可选：仅用于 AutoDL 视频提示词优化，与上面的供应商配置完全独立
MINIMAX_H3_CONTEXT_API_KEY=your_minimax_official_api_key_here
MINIMAX_H3_CONTEXT_CREATE_URL=https://api.minimaxi.com/v2/h3_context_ir
MINIMAX_H3_CONTEXT_QUERY_URL=https://api.minimaxi.com/v2/query/video_generation/{task_id}
```

分别启动后端和前端：

```bash
npm run dev:server
npm run dev
```

默认地址：

- 前端：Vite 输出的本地地址，通常为 `http://localhost:5173`
- 后端：`http://127.0.0.1:3001`

如前端端口变化，需要把对应 Origin 加入 `CORS_ORIGINS`。

## 常用命令

```bash
npm run dev          # 前端开发服务器
npm run dev:server   # 后端开发服务器
npm run dev:all      # 同时启动前后端
npm test             # 单元测试与后端集成测试
npm run lint         # Oxlint
npm run build        # TypeScript 检查并构建前端
```

## 数据与安全

- `XAI_API_KEY` 只能配置在后端环境变量或供应源表中，禁止放入 `VITE_` 变量；前端只显示掩码。
- 首次启动会把环境变量导入为默认供应源，并为 Chat/图片/视频写入默认绑定；之后在“接口”页维护。
- `generations.db` 保存任务、资源、幂等键、供应源和能力绑定；SQLite 启用 WAL、外键和 busy timeout。
- `media/` 保存下载完成的图片和视频。
- AutoDL 首帧、尾帧、多图和音频均支持 URL 或 base64 data URI；本地 `/media/*` 素材会由后端读取并转换为 data URI，不要求公网 `PUBLIC_BASE_URL`。
- 配置 `MINIMAX_H3_CONTEXT_API_KEY` 后，AutoDL 视频开启“优化”会只调用 MiniMax 官方 H3-Context-IR；该 Key 不进入供应源表、不复用 Chat/图片/视频绑定，也不会返回前端。
- 多图/音频 base64 会显著增大 JSON 请求体；默认 `MAX_JSON_BODY_BYTES` 为 450MB，单项素材仍受 `MAX_UPLOAD_BYTES` 限制。
- 默认只绑定 `127.0.0.1`，默认 CORS 仅允许本地 Vite 端口。
- 删除记录和清理孤立文件是不可逆操作，界面会要求明确确认。

## 文档

- [架构](docs/architecture.md)
- [后端 API](docs/api.md)
- [数据模型](docs/data-model.md)
- [开发约定](docs/conventions.md)
- [测试说明](docs/testing.md)
- [当前进度](progress.md)
