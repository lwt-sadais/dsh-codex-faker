# Context window id

为 OpenAI Responses 请求补一个按会话变化的 `x-codex-*` 头。

## 为什么需要

部分 Codex 形状的网关（例如开着客户端白名单的 sub2api）要求请求至少携带一个
`x-codex-*` 头，否则返回 `403 This account only allows Codex official clients`。
多数客户端会把这条 403 显示成「API 密钥无效」，因为 401 与 403 在错误分类里同属鉴权失败。

DSH 的自定义 provider 头是静态字典，写一次就固定，无法按会话变化。本插件挂到 pi-ai
适配器每个模型请求都会触发一次的 `llm-pi-ai/request-headers` waterfall 上，在请求发出前
把该头补上：不代理、不改 base URL、不在配置里写死。

## 行为

- 默认头名 `x-codex-window-id`，可改成网关要求的任意 `x-codex-*` 名字。
- 默认粒度是「每会话一个」：用会话 id 经 SHA-256 派生，同一会话多轮保持同值，
  不同会话不同值，且不保存任何状态。
- `mode: request` 改为每请求生成新 UUID。
- `value` 非空时固定使用该字面值，便于手工排查。
- 只有 `providers` 里列出的 provider 会被处理，`["*"]` 表示全部。

## 配置

| 字段 | 类型 | 默认值 | 含义 |
|---|---|---|---|
| `mode` | `session` \| `request` | `session` | 每会话一个，还是每请求一个。 |
| `header` | string | `x-codex-window-id` | 要写入的头名。 |
| `providers` | string[] | `["codex"]` | 生效的 provider id；`["*"]` 为全部。 |
| `salt` | string | `""` | 派生时的命名空间，避免两个 profile 算出同样的 id。 |
| `value` | string | `""` | 非空时固定使用该值，忽略 `mode`。 |

bundle 自带的 patch 已设成 `mode: session`、`header: x-codex-window-id`、
`providers: [codex]`。要改就在 **插件** 面板改这一行的 `config`，不要改已安装的包文件。

## 验证

1. 安装后确认 **会话窗口标识** 这一行存在且已启用。
2. 新开一个会话向目标 provider 发一句话，原来的 403 变成正常流式返回。
3. 想确认 id 真的在变：在网关侧看两个会话的请求日志，`x-codex-window-id` 应不同，
   而同一个会话内的多轮请求保持同值。

## 限制

- 这个 id 是派生出来的，没有在任何地方注册。若网关要求的是它自己签发的 id，本插件满足不了。
- 会话标题生成等内部调用没有 `sessionId`，这些请求退化为随机值。
- 事件属于 DSH 内部 API，大版本升级后签名可能变化，升级时请先复核 `dsh-llm-pi-ai`。
- 插件只解决「头是否存在」这一层判断。若网关是按 plan 权益拒绝，仍然会失败。

## 开发

```bash
node test/smoke.mjs
```

## 许可

MIT，见 `LICENSE`。
