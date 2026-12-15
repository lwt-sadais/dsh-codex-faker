# Context window id

为 OpenAI Responses 请求补齐 Codex 客户端身份的两个头。

## 为什么需要

Codex 形状的网关（OpenAI 自己的 `chatgpt.com/backend-api/codex`，或开着客户端白名单的
sub2api 之类中转）对每个请求独立检查两件事：

1. `originator` 头是否指向它认识的客户端；
2. 是否至少携带一个 `x-codex-*` 头。

普通 OpenAI Responses 客户端两条都不满足，于是拿到
`403 This account only allows Codex official clients`；多数客户端把这条显示成「API 密钥无效」，
因为 401 与 403 在错误分类里同属鉴权失败。

**只补其中一个仍然被拒**：只发 `originator`、或只发指纹头，实测都还是 403。本插件一次补两个。

## 行为

- 设 `originator: codex_cli_rs`，并按请求写一个 `x-codex-window-id`。
- 指纹头默认粒度是「每会话一个」：用会话 id 经 SHA-256 派生，同一会话多轮保持同值，
  不同会话不同值，且不保存任何状态。
- `mode: request` 改为每请求生成新 UUID。
- `value` 非空时固定使用该字面值，便于手工排查。
- `originator: ""` 关闭身份头，适用于只校验指纹的网关。
- 先按 provider id 匹配 `providers`：不区分大小写，默认按包含判定，配 `codex` 时
  `codex2`、`codex-astra`、`my-codex` 都会命中。
- provider id 未命中时，再从 `llm.listProviders()` 读取当前 provider 的显示名称，与
  `providers` 去掉首尾空白后忽略大小写做精确比较。`match` 只控制 provider id 的比较方式；
  显示名称始终精确匹配，因此 id 为 `supapi`、显示名称为 `codex` 的路由默认命中，而
  `Codex 备用` 不会命中。显示名称在每次请求时读取；查询失败时只保留 provider id 匹配，
  不中断请求。`["*"]` 表示全部。

## 配置

| 字段 | 类型 | 默认值 | 含义 |
|---|---|---|---|
| `mode` | `session` \| `request` | `session` | 每会话一个，还是每请求一个。 |
| `match` | `contains` \| `prefix` \| `exact` | `contains` | provider id 与 `providers` 的比较方式；显示名称始终精确匹配。 |
| `header` | string | `x-codex-window-id` | 指纹头名。 |
| `originatorHeader` | string | `originator` | 身份头名。 |
| `originator` | string | `codex_cli_rs` | 身份值；空字符串表示不写这个头。 |
| `providers` | string[] | `["codex"]` | 生效的 provider id 和显示名称目标；`["*"]` 为全部。 |
| `salt` | string | `""` | 派生时的命名空间，避免两个 profile 算出同样的 id。 |
| `value` | string | `""` | 非空时固定使用该值，忽略 `mode`。 |

bundle 自带的 patch 已设成 `mode: session`、`header: x-codex-window-id`、
`originator: codex_cli_rs`、`providers: [codex]`。要改就在 **插件** 面板改这一行的 `config`。

## 验证

1. 安装后确认 **会话窗口标识** 这一行存在且已启用。
2. 新开一个会话向目标 provider 发一句话，原来的 403 变成正常流式返回。
3. 想确认 id 真的在变：在网关侧看两个会话的请求日志，`x-codex-window-id` 应不同，
   而同一个会话内的多轮请求保持同值。

## 限制

- 这个 id 是派生出来的，没有在任何地方注册。若网关要求的是它自己签发的 id，本插件满足不了。
- 会话标题生成等内部调用没有 `sessionId`，这些请求退化为随机值。
- 事件属于 DSH 内部 API，大版本升级后签名可能变化，升级时请先复核 `dsh-llm-pi-ai`。
- 插件只解决「客户端身份」这一层判断。若网关是按 plan 权益拒绝，仍然会失败。

## 开发

```bash
node test/smoke.mjs
```

## 许可

MIT，见 `LICENSE`。
