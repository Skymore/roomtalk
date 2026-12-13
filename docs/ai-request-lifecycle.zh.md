# 一次 AI 请求如何完成

浏览器收到发送回执时，生成可能还没开始。要判断是否完成，普通聊天看 `assistant_runs` 和最终消息，工作区看 `room_agent_turns` 和该轮的消息。两条路径都通过房间事件同步最终状态。

```mermaid
flowchart TD
  Input["输入框 / 图片上传完成"] --> Socket["Socket.IO 请求"]
  Socket --> Gate["成员、发言权限、房间类型和附件归属"]
  Gate --> Route{"房间类型"}
  Route -->|普通聊天| Check["校验模型权限与图片能力"]
  Check -->|新提问| Save["事务内按 clientMessageId 去重并写入提问"]
  Save -->|重复| Existing["返回原消息，本次不再启动"]
  Save -->|首次| Run["同一事务内截取上下文并写入占位、任务、事件和待派发记录"]
  Check -->|直接提问| History["截取历史，事务写入占位、任务、事件和待派发记录"]
  Check -->|编辑或重试| Replace["同一事务内修改历史并写入替代任务及待派发记录"]
  Replace --> Relay
  History --> Relay
  Run --> Relay["TaskDispatchRelay → BullMQ"]
  Relay --> Worker["ai-worker 领取带代次的租约并调用模型"]
  Worker -->|增量| Pub["Redis Pub/Sub → App 鉴权 → 本地 Socket.IO"]
  Worker --> Stage["暂存 terminal_payload"]
  Stage --> Project["事务提交消息、任务状态和费用"]
  Route -->|工作区| Workspace["有新提问时先保存并去重"]
  Workspace -->|重复| Existing
  Workspace -->|首次或已有历史| Turn["beginCodeAgentTurn 获取房间租约"]
  Turn --> Sandbox["E2B 守护进程执行，处理工具和控制事件"]
  Sandbox -->|增量| Live["App → Socket.IO"]
  Sandbox --> Finish["finishCodeAgentTurn 提交本轮结果"]
  Project --> Sync["房间事件回放或快照校准"]
  Finish --> Sync
  Pub --> UI["客户端消息列表"]
  Live --> UI
  Sync --> UI
```

## 入口与回执

- [MessageInput](../client-heroui/src/components/MessageInput.tsx) 的 `handleAskAI` 在普通聊天中先检查所选模型是否支持识图。纯文本模型会提示切换并保留草稿。校验通过后，先上传选中的图片，拿到消息 ID，再通过 [socket.ts](../client-heroui/src/utils/socket.ts) 发送提问。图片上传独立于提问事务。
- 图片和引用消息按房间与消息 ID 查询，局部查询绕过整房间消息缓存。上下文和消息分页只加载本页所需的媒体元数据。
- [aiHandlers](../server/src/socket/aiHandlers.ts) 处理 `send_message_and_ask_ai`。同一房间、同一发送者和同一 `clientMessageId` 命中原消息时，只确认原消息。本次回执的 `aiStarted: false` 表示本次没有新启动任务，不能据此判断原任务是否已完成。主动再问一次用新的请求。
- 普通聊天和 A2UI 跟进通过 `appendMessageIdempotent` 在同一房间锁和事务下保存提问、截取历史、创建占位消息和任务。进程在提交前退出会整体回滚。如果明确捕获创建任务失败，回滚到保存点并单独提交提问，回执带 `aiError`。工作区仍分两步保存提问和启动轮次。
- `ask_ai` 使用已有历史。普通聊天重试和 `edit_message_and_ask_ai` 先检查权限和模型资格，再锁定房间，按目标截取历史。目标消失时停止。历史变更与替代任务一同提交，入队前失败会保留原提问、回答、附件和房间事件。入队后模型生成失败仍写入错误消息。普通聊天带新提问或 A2UI 跟进时，以刚保存的消息为截止点。上下文条数包含本次提问，设为 0 或 1 时只用当前提问。

## 普通聊天的执行和恢复

1. [PostgresStore](../server/src/repositories/postgresStore.ts) 固化模型、角色和上下文。不修改历史的 `ask_ai` 走 `createAssistantRunWithMessage`。事务提交后服务端确认启动，并唤醒 [派发器](../server/src/services/taskDispatchRelay.ts)。队列只携带版本和 `runId`，以 `runId` 作为任务 ID。派发失败由数据库待派发记录重试，已派发但队列任务丢失时由 [对账器](../server/src/services/assistantRunQueueReconciler.ts) 修复。
2. [Worker](../server/src/aiWorker.ts) 先按模型提供商申请并发额度，再通过 [processAssistantRunJob](../server/src/services/assistantRunBullProcessor.ts) 原子领取任务，定期续租。旧代次失去写入权。进入执行阶段时重新检查模型使用资格，再由 `executeAssistantRun` 调用模型。若外部模型已接受请求而进程在暂存结果前退出，恢复时仍可能重复调用外部模型。
3. 带图时，Worker 校验本轮提问与请求者、图片所属房间、上传者和格式。只为本次提问引用的 JPEG、PNG、WebP 或 GIF 生成 15 分钟有效的 HTTPS 读取地址。[messageDomain](../server/src/services/messageDomain.ts) 按选择顺序构造 `image_url` 或 Anthropic `image` 内容块。其他历史媒体仅保留文字标签。请求快照保存消息 ID，供应商报错也会去除临时地址。
4. [事件桥](../server/src/services/assistantRunEvents.ts) 按目标顺序交付。等待同一房间鉴权时到达的片段留给下一批重新鉴权。浏览器通过 [AITransientStreamGate](../client-heroui/src/utils/aiTransientStreamGate.ts) 过滤旧代次和重复序号。[useRoomMessageEvents](../client-heroui/src/hooks/useRoomMessageEvents.ts) 暂存早于占位消息的片段，重连时通过持久房间事件或快照校准。
5. `stageAssistantRunTerminal` 把结果暂存在 `finalizing`。遇到短暂断连、超时、死锁或序列化冲突时，当前 Worker 等待 250 毫秒，用同一代次的结果重试暂存一次。若首次提交成功但回执丢失，复用已暂存结果。随后 `projectAssistantRunTerminal` 在事务内更新消息、运行状态和费用。首次写最终消息失败时通知 `persisted: false`，队列重试只处理暂存结果，跳过模型并发额度申请。投影先锁房间再锁任务，与删除消息时的锁顺序一致。已提交后，单条临时通知失败不会触发重新生成，也不会阻断后续完成和费用通知。

## 工作区的执行和恢复

[CodeAgentSessionService](../server/src/services/codeAgentSessionService.ts) 的 `startTurn` 检查后端、权限、额度和提示内容，通过 `beginCodeAgentTurn` 建立轮次、占位消息和房间租约。服务准备沙箱、连接和工作区后，按顺序处理文本、工具、审批和用量事件。工具调用可能切分文本段，单段 `ai_stream_end` 只表示该段结束。

运行中继续发言可用 `queue_code_agent_input` 保存排队输入，或由控制接口引导、打断当前轮次。完成、失败或中断时由 `finishCodeAgentTurn` 提交轮次和关联数据，服务清理运行资源、释放租约并检查下一条输入。异常退出后只恢复租约过期的轮次。详见[工作区架构](code-agent-runtime-architecture.md)。

## 排查顺序

| 现象 | 优先检查 |
| --- | --- |
| 发送后只看到自己发的消息 | 从 `roomId` 和 `clientMessageId` 找到用户消息，核对启动回执中的 `aiError` 和 `aiMessageId`。 |
| 模型看不到图片 | 核对模型的 `supportsImages`、请求快照中最后一条提问的 `codeAgentImageMessageIds`、图片归属和格式。不要在日志中记录临时链接。 |
| 普通聊天一直排队 | 由 `aiMessageId` 找 `assistant_runs.id`，对照 `task_dispatch_outbox`、同 ID 的 BullMQ 任务、`/api/status` 的 Worker 心跳及积压。 |
| 已有部分文本但迟迟没结束 | 对照 `runId`、`generation`、租约到期时间与 `finalizing` 状态，区分模型仍在生成、结果等待落库和浏览器漏收通知。 |
| 工作区没有继续 | 从 `roomId`、`turnId` 查轮次状态、待审批操作、沙箱连接、租约和排队消息。 |
