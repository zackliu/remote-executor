# Remote Agent V1 Task List

只覆盖 `v1`。  
不包含 `P1` 交互式 session、git、复杂恢复、复杂权限控制、线上 daemon、`connect` event handler。

## 使用规则

- 开始任何实现前，先阅读 `architecture.md` 和 `coding_guidance.md`。
- 只做本文件里的 `v1` 交付，不主动扩 scope。
- 每次提交工作时，必须更新本文件中的任务状态、备注、验证结果、`Work Log`。

## 状态约定

- `[ ]` 未开始
- `[-]` 进行中
- `[x]` 已完成
- `[!]` 阻塞

## 总体原则

- 一个 milestone 必须对应一块可以落地的代码交付物，而不是抽象设计完成。
- 每个 milestone 结束时，都必须至少有一个可运行入口或可执行测试。
- 实现顺序按“先容易独立验证，再做端到端串联”安排。

## Milestone 1: Shared Contracts Package

### 交付物

- 一份共享 contracts 代码模块，供 daemon、executor、MCP 共用
- 覆盖 `v1` 的 payload types / schema
- 覆盖 `v1` 的 capability manifest types / schema
- 覆盖 registry model 的类型定义和状态流转逻辑

### 里程碑完成标准

- daemon 和 executor 后续都可以直接依赖这份 contracts 模块
- 所有 `v1` 消息结构都有明确类型或 schema
- 有独立单元测试，不依赖 Web PubSub 实际连通

### 验证方式

- 本地 contracts 单元测试通过

### 任务

- [x] `T1` 定稿 payload contracts
  - 备注：新增 `packages/contracts` 共享包，定义了 `v1` envelope、discovery / invoke / stream / result / artifact 全量消息 schema，以及 `task.run`、`fs.*`、`artifact.*` 的参数与结果 contracts。
  - 验证：`npm test`

- [x] `T2` 定稿 capability manifest contracts
  - 备注：补充 capability manifest schema、显式 `v1` tool 名单、唯一性校验，以及 capability 索引和查询辅助函数。
  - 验证：`npm test`

- [x] `T3` 定稿 registry model contracts
  - 备注：补充 registry record schema、租约阈值策略，以及 `hello / heartbeat / capabilities / goodbye` 的纯状态流转函数和在线状态推导逻辑。
  - 验证：`npm test`

## Milestone 2: Runnable Executor Discovery Slice

### 交付物

- 一个可启动的 executor 进程
- executor 配置加载
- Web PubSub client 连接
- `executor.hello`
- `executor.heartbeat`

### 里程碑完成标准

- 启动 executor 后，能稳定连接指定 hub
- executor 会自动加入 `discovery` 和 `executor:{executorId}`
- executor 会主动发送 hello 和 heartbeat
- 断线后能自动重连并恢复基础上报

### 验证方式

- 本地 smoke test 或手工启动验证，确认连接、hello、heartbeat 都出现

### 任务

- [x] `T4` 实现 executor 启动与配置加载
  - 备注：新增 `packages/executor` 可执行包，支持环境变量加载 executor 基本信息、tags、heartbeat 配置，并支持匿名 endpoint、显式 client URL、service client 签发 token 三种接入方式；后续补充 `WEB_PUBSUB_HUB` 默认值 `rexec`，并允许通过 `--executor-id` / `--id` 启动参数覆盖 `EXECUTOR_ID`。2026-04-29 追加统一测试侧 Web PubSub 占位配置，避免资源名散落在各测试文件中。
  - 验证：`npm test`；`npm run build`；2026-04-28 补充验证：`npm test -w packages/executor`；`npm run build -w packages/executor`；2026-04-29 追加验证：`npm test -w packages/executor`

- [x] `T5` 实现 executor Web PubSub 连接
  - 备注：接入 `@azure/web-pubsub-client` 可靠协议客户端，默认启用自动重连；同时支持用 `WebPubSubServiceClient.getClientAccessToken()` 本地签发带 groups/roles 的 client URL。当前 `rexec` 匿名接入可连接，但不具备 `discovery` group 权限，因此实际 smoke 走 service-client token 模式。
  - 验证：`npm test`；`npm run build`；本地 smoke：`connected`

- [x] `T6` 实现 `executor.hello`
  - 备注：executor 连接后会构造并向 `discovery` group 发布 `executor.hello`，同时监听 `discovery.probe` 并重新发送 hello。
  - 验证：`npm test`；本地 smoke：`hello published`

- [x] `T7` 实现 `executor.heartbeat`
  - 备注：executor 启动后按配置周期发布 `executor.heartbeat`，当前实现先按 `idle / 0 runningRequests` 上报，为后续 `task.run` 接入预留状态来源。
  - 验证：`npm test`；本地 smoke：`heartbeat published`

## Milestone 3: Runnable Daemon Discovery Slice

### 交付物

- 一个可启动的 daemon 进程
- daemon Web PubSub admin/client 接入
- executor registry
- `discovery.probe`
- 基础 inventory 输出能力

### 里程碑完成标准

- daemon 启动后能收到 executor hello / heartbeat
- daemon 能维护 executor 在线状态
- 先启 executor、后启 daemon 时，`discovery.probe` 能恢复发现
- daemon 至少能在本地输出当前 inventory，便于后续 MCP 接入前调试

### 验证方式

- 本地同时启动一个 daemon 和一个 executor，观察 inventory 正常出现与更新

### 任务

- [x] `T8` 实现 daemon 启动与配置加载
  - 备注：新增 `packages/daemon` 可执行包，支持从环境变量加载 daemon 基本身份、registry lease 阈值、inventory 输出周期，并提供本地启动入口；后续补充 `WEB_PUBSUB_HUB` 默认值 `rexec`，减少本地与 smoke 启动配置。2026-04-29 追加统一测试侧 Web PubSub 占位配置，daemon/executor 共享同一份 test helper。
  - 验证：`npm test`；`npm run build`；2026-04-28 补充验证：`npm test -w packages/daemon`；`npm run build -w packages/daemon`；2026-04-29 追加验证：`npm test -w packages/daemon`

- [x] `T9` 实现 daemon Web PubSub admin/client 接入
  - 备注：daemon 同时接入 `WebPubSubServiceClient` 和 `WebPubSubClient`，前者负责管理端发消息，后者负责实时订阅 discovery 流；client 通过 service client 本地签发 token，并加入 `discovery` 与 `daemon:{daemonId}`。
  - 验证：`npm test`；`npm run build`；本地 smoke：`webpubsub connected`

- [x] `T10` 实现 executor registry
  - 备注：新增内存 registry，复用 contracts 中的 lease/state transition 逻辑处理 `executor.hello` / `heartbeat` / `capabilities` / `goodbye`，并按周期刷新 `online/suspect/offline`，输出本地 inventory snapshot。
  - 验证：`npm test`；本地 smoke：`inventory snapshot`

- [x] `T11` 实现 `discovery.probe`
  - 备注：daemon 连接后会向 `discovery` group 发布 `discovery.probe`；先启 executor、后启 daemon 时，executor 能收到 probe 并重发 hello，daemon 随后恢复 inventory。
  - 验证：`npm test`；本地 smoke：`discovery probe published`，随后收到 `executor.hello`

## Milestone 4: Runnable Remote Run Slice

### 交付物

- executor 侧 `task.run`
- executor 侧 `task.cancel`
- daemon request routing
- `tool.ack` / `stream.chunk` / `tool.result` 处理
- 一条完整的远程执行链路

### 里程碑完成标准

- daemon 能把一个 `remote.run` 风格请求路由到指定 executor
- executor 能执行命令并流式返回 stdout/stderr
- daemon 能接收最终结果并结束该 request
- 长任务可被取消

### 验证方式

- 单 executor 端到端 smoke test：执行短命令、长输出命令、可取消长任务

### 任务

- [x] `T12` 实现 executor 侧 `task.run`
  - 备注：executor 新增本地 task runner，支持 shell 命令执行、环境变量/CWD 传入、超时结束，并在任务执行期维护 heartbeat 中的 `busy / runningRequests` 状态。
  - 验证：`npm test`；`npm run build`；本地 smoke：短命令 `echo remote-agent-short` 返回 `ok=true exitCode=0`

- [x] `T13` 实现 streaming 回传
  - 备注：executor 现在会发送 `tool.ack`、`stream.open`、`stream.chunk`、`stream.close`、`tool.result`；daemon 维护 pending request，按 requestId 聚合 stdout/stderr 并在最终结果时返回。
  - 验证：`npm test`；本地 smoke：长输出命令 `for /l %i in (1,1,12) do @echo line-%i` 返回完整 12 行 stdout

- [x] `T14` 实现 `task.cancel`
  - 备注：daemon 可向指定 pending request 路由 `tool.cancel`；executor 收到后终止本地进程，并以 `ok=false exitCode=null` 结束原 `task.run` 请求。
  - 验证：`npm test`；本地 smoke：长任务在约 2.5s 后取消，返回部分 stdout `tick-1..3` 和 `ok=false exitCode=null`

- [x] `T15` 实现 daemon request routing
  - 备注：daemon 新增 `task.run` invoke envelope 构造、`executor:{id}` control group 路由、`daemon:{id}` reply group 聚合，以及单次 `remote.run` 启动模式，便于在 MCP 之前直接验证端到端调用。
  - 验证：`npm test`；`npm run build`；本地 smoke：短命令、长输出、可取消长任务三类链路均通过

## Milestone 5: Runnable MCP Command Slice

### 交付物

- 一个可启动的本地 MCP server，底层接现有 daemon
- discovery 类 MCP tools
- 执行类 MCP tools
- 一条从 Codex -> MCP -> daemon -> executor 的真实命令执行链路

### 里程碑完成标准

- Codex 能发现并连接本地 daemon 暴露的 MCP server
- agent 能通过 MCP 调用 executor inventory 和远程命令执行
- 至少完成一轮真实命令执行与取消验证
- MCP 层不引入额外业务逻辑，只做 northbound 映射

### 验证方式

- MCP 集成测试或手工调用验证通过，确认 Codex 能通过 executor 执行命令

### 任务

- [x] `T16` 实现 MCP server 基础框架
  - 备注：新增 `createDaemonMcpServer()`、`remote-agent-mcp` streamable HTTP 主入口与 `remote-agent-mcp-stdio` 开发调试入口，直接复用现有 `RemoteDaemon`；同时补充 daemon stderr-only logger 配置，避免 stdio 调试入口被普通日志污染。
  - 验证：`npm test`；`npm run build`

- [x] `T17` 实现 discovery 类 MCP tools
  - 备注：新增 `executors.list`、`executors.get`、`executors.find`，直接映射 daemon registry / inventory；补充 in-memory MCP 集成测试覆盖工具发现与 discovery 调用。2026-04-29 追加 `executors.get` 的 `executor instruction` overlay，读取单机详情时会返回 daemon 内存中的 instruction 和 `instructionUpdatedAt`。
  - 验证：`npm test`；`npm run build`；2026-04-29 追加验证：`npm test -w packages/daemon`；`npm run build -w packages/daemon`

- [x] `T18` 实现执行类 MCP tools
  - 备注：新增 `remote.run`、`remote.cancel`、`remote.request_status`，复用现有 daemon request routing，并补充 daemon 侧 request snapshot 查询，支持 detached run 后取消与轮询。2026-04-29 追加 `executor.instruction.set`，允许通过 MCP 对已知 executor 做全量 instruction 覆盖，供后续 session 使用。
  - 验证：`npm test`；`npm run build`；2026-04-29 追加验证：`npm test -w packages/daemon`；`npm run build -w packages/daemon`

- [x] `T19` 做 Codex through MCP 命令验证
  - 备注：新增独立 live integration test，真实启动另一个工作目录下的 executor 与本地 `remote-agent-mcp`，通过 official MCP client 走 `executors.get`、`remote.run` 目录列举、`remote.cancel` 长任务取消；同时修复 executor 在 `tool.cancel` 先于/贴近 `tool.invoke` 到达时的 pre-start cancel race。
  - 验证：`npm test` 中 `mcp.test.ts` 通过；`npm run test:integration -w packages/daemon`；`npm run build`

## Milestone 6: Runnable Remote FS Slice

### 交付物

- executor 侧 `fs.stat`
- executor 侧 `fs.list`
- executor 侧 `fs.read`
- executor 侧 `fs.write`
- executor 侧 `fs.patch`
- executor 侧 `fs.search`
- daemon 对这些请求的路由与结果处理

### 里程碑完成标准

- daemon 能对指定 executor 发起全部 `v1 fs.*` 请求
- 文本文件读写、补丁、搜索都能稳定返回
- 文件错误以明确失败返回，而不是吞错

### 验证方式

- 本地文件操作集成测试通过

### 任务

- [ ] `T20` 实现 `fs.stat` / `fs.list`
  - 备注：
  - 验证：

- [ ] `T21` 实现 `fs.read` / `fs.write`
  - 备注：
  - 验证：

- [ ] `T22` 实现 `fs.patch`
  - 备注：
  - 验证：

- [ ] `T23` 实现 `fs.search`
  - 备注：
  - 验证：

## Milestone 7: Runnable Artifact Slice

### 交付物

- `artifact.put`
- `artifact.get`
- 大输出降级到 artifact
- daemon 侧 artifact 引用处理

### 里程碑完成标准

- 大于普通消息阈值的内容不会直接塞进普通消息通道
- daemon 能拿到 artifact 引用并读回内容
- `task.run` 在大输出场景下仍然能稳定完成

### 验证方式

- 大输出命令集成测试通过

### 任务

- [ ] `T24` 实现 `artifact.put`
  - 备注：
  - 验证：

- [ ] `T25` 实现 `artifact.get`
  - 备注：
  - 验证：

- [ ] `T26` 接入 `task.run` 大输出降级
  - 备注：
  - 验证：

## Milestone 8: Runnable MCP FS / Artifact Slice

### 交付物

- 文件类 MCP tools
- 传输类 MCP tools

### 里程碑完成标准

- MCP client 能发现新增的文件与传输工具
- agent 能通过 MCP 调用 executor 文件操作、上传下载
- MCP 层不引入额外业务逻辑，只做 northbound 映射

### 验证方式

- MCP 集成测试或手工调用验证通过

### 任务

- [ ] `T27` 实现文件类 MCP tools
  - 备注：
  - 验证：

- [ ] `T28` 实现传输类 MCP tools
  - 备注：
  - 验证：

## Milestone 9: V1 Acceptance

### 交付物

- 一套 `v1` 端到端验证结果
- 单机链路验证
- 多 executor 并发验证
- 断线重连基础验证

### 里程碑完成标准

- 本地 daemon + 多个 executor 的基本场景可重复跑通
- agent 通过 MCP 可以完成至少一轮真实操作
- 并发多个独立 tool call 时，daemon 能分别路由和返回
- executor 断线重连后，发现链路恢复正常

### 验证方式

- 端到端 smoke test / 集成测试通过

### 任务

- [ ] `T29` 做单机端到端验证
  - 备注：
  - 验证：

- [ ] `T30` 做多 executor 并发验证
  - 备注：
  - 验证：

- [ ] `T31` 做断线与重连基础验证
  - 备注：
  - 验证：

## Deferred

这些不属于 `v1`，先不做：

- `session.*`
- `git.*`
- 复杂任务恢复
- 多机批量接口
- 复杂权限控制
- 线上 daemon + `connect` event handler + naming whitelist

## Work Log

- 2026-04-21: 重写 task list，改为以代码交付物和里程碑验收为主。
- 2026-04-21: 完成 `T1` `T2` `T3`，新增 `packages/contracts` 共享包并通过 contracts 单元测试与构建验证。
- 2026-04-21: 完成 `T4` `T5` `T6` `T7`，新增可启动 executor 包并用 service-client token 在 `rexec` hub 上完成连接、hello、heartbeat smoke。
- 2026-04-21: 完成 `T8` `T9` `T10` `T11`，新增可启动 daemon 包并在 `rexec` hub 上完成 discovery.probe、registry 和 inventory 恢复 smoke。
- 2026-04-21: 完成 `T12` `T13` `T14` `T15`，打通 daemon->executor 的 `task.run`/streaming/cancel 链路，并在 `rexec` hub 上完成短命令、长输出、可取消长任务 smoke。
- 2026-04-21: 调整 roadmap，在 `task.run` 后插入 “Runnable MCP Command Slice”，将 Remote FS / Artifact / 后续 MCP 文件传输能力整体后移。
- 2026-04-21: 完成 `T16` `T17` `T18`，并部分完成 `T19`；新增本地 stdio MCP server、discovery/command tools 与 official MCP client 集成测试，live executor smoke 仍待具备 Web PubSub 环境。
- 2026-04-21: 完成 `T19`；新增基于 Azure Web PubSub 的 live MCP integration test，真实验证 executor 发现、目录列举与取消链路，并修复 executor pre-start cancel race。
- 2026-04-21: 补充 `README.md`，整理真实启动、测试矩阵、Codex/Copilot MCP 配置与无害 smoke 流程。
- 2026-04-21: 收口 streamable HTTP MCP 默认启动；补充 `start:http` / `start:stdio` / `dev:http` / `dev:stdio` 脚本、HTTP 配置测试，并把 README 改写为“先启动 HTTP MCP，再由 Codex/Copilot 连接 `/mcp`”。
- 2026-04-28: 更新 `T4`，为 executor 配置补充默认 `rexec` hub 与 `--executor-id` / `--id` CLI 参数，并通过 `packages/executor` 单测与构建验证。
- 2026-04-28: 更新 `T8`，为 daemon 配置补充默认 `rexec` hub，并通过 `packages/daemon` 单测与构建验证。
- 2026-04-29: 更新 `T17` `T18`，为 daemon 增加内存态 `executor instruction`、`executor.instruction.set` MCP tool，并让 `executors.get` 返回 instruction overlay；通过 `packages/daemon` 单测与构建验证。
- 2026-04-29: 调整开发期 CLI 入口，为 `executor` / `daemon` 增加 `ra-exec` / `ra-daemon` bin alias，并补充 `npm link` 使用说明；通过 workspace 构建验证。
- 2026-04-29: 补充 `ra-mcp` bin alias，允许开发期通过 `npm link` 在任意目录直接启动 HTTP MCP 入口；通过 workspace 构建验证。
- 2026-04-29: 修复 `ra-mcp` Windows npm link shim，给 `mcp-main.ts` / `mcp-stdio-main.ts` 补齐 shebang，使 CLI shim 正常通过 `node` 启动而不是按 `.js` 文件关联打开；通过 daemon 构建与 relink 验证。
- 2026-04-29: 进一步把 `executor` / `daemon` 的 CLI bin 改为稳定的 Node launcher 脚本，不再直接指向 `dist/*.js`，彻底消除 Windows `npm link` shim 对 `.js` 文件关联的依赖；通过 workspace 构建与 relink 验证。
- 2026-04-29: 更新 `T4` `T8`，新增仓库级 `test-support/webpubsub.ts`，统一 daemon/executor 测试使用的 Web PubSub 占位 endpoint/hub/connection string；通过 `npm test -w packages/executor` 与 `npm test -w packages/daemon` 验证。
