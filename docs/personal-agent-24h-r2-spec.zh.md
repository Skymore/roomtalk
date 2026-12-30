# 第二轮验收规格 · 输入、执行与找回

对应[开发计划](personal-agent-24h-r2-plan.zh.md)。以下是首批反例与验收条件。测试记录区分模拟执行、隔离数据库和上线后的只读检查。

## R2-01 让目标按填写的内容和日期执行

[目标表单](../client-heroui/src/components/PersonalAgentGoals.tsx)允许只写标题。[调度器](../server/src/services/personalAgentScheduler.ts)和[写入事务](../server/src/repositories/postgresStore.ts)都取了可能为空的描述。四种排程各测缺省、纯空白和正常描述，前两组共八例在执行器读取时得到空指令。

- 有描述用描述，缺省或空白用标题。只在生成执行内容时取值，保存的描述保持原意。调度读完之后、事务拿锁之前改名或清空描述，以锁内当前目标为准。并发调度只产生一份工作，保留暂停、到期和手动规划语义。
- [保存目标](../server/src/services/personalAgentGoals.ts)时，2027 年 2 月 29 日、2 月 30 日、4 月 31 日均被自动滚入下个月。[日期解析器](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/parse)在不同实现下会接受部分越界日期。一次性时间按[公历月份与闰年](https://www.rfc-editor.org/rfc/rfc3339.html#section-5.7)校验，在写入前拒绝不存在的日期。保留带时区偏移的合法输入、合法闰日、现有将来时间要求和版本冲突检查。覆盖表单和会话工具的共用入口。

## R2-02 选字时不发送消息

[个人助理输入框](../client-heroui/src/components/PersonalAgentConversation.tsx)在中文组合结束、紧跟键码 229 的回车时，空闲会发送一次，执行中会排队一次，草稿被清空。[浏览器事件顺序](https://developer.mozilla.org/en-US/docs/Web/API/Element/keydown_event#keydown_events_with_ime)允许组合结束事件早于这次按键。

- 使用[项目现有组合输入判定](../client-heroui/src/utils/keyboardComposition.ts)。组合中、229、组合刚结束三种情况都不提交，不丢文字、图片或编辑状态。保留普通回车、换行、显式发送和现有排队语义。
- 分别在空闲和执行中验证选字请求为零，组合结束保护期之后明确回车只提交一次。浏览器模拟键盘事件与实体输入法实测分开记录。

## R2-03 预览失败时打开已保存的副本

[文件弹窗](../client-heroui/src/components/PersonalAgentFiles.tsx)在保存表单成功后读取副本遇到 503，仍然展示原表单和保存按钮。第二次点击创建了另一份文件。按 [HTTP 重试语义](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)分别处理已确认的写入和后续读取。

- 收到新文件编号后，保留它和文件名，预览失败时重试只读同一份文件。写入本身失败则保留可改的原稿。文件库、任务和邮件原件入口都应正确返回，关闭、切换文件或账号后迟到的响应不能重新打开旧内容。失权清除受限信息。
- 用合成 PDF 记录完整请求序列。成功写一次、首次读失败、重读成功，必须只有一次写入，且显示同一份副本；验证失败后关闭、失权和正常保存。错误靠近操作，按[表单反馈要求](https://www.w3.org/WAI/WCAG22/Understanding/error-identification.html)提供清楚的文字和键盘可达的动作，不保留重复的成功提示。

## R2-04 在目标里安排时间

当前新建固定为手动执行。已有定时目标的详情看不到时区与下次执行。一次性目标过期后点恢复，服务端要求未来时间，界面没有改期入口。参考 [Google Tasks 重复任务编辑](https://support.google.com/tasks/answer/12132599?hl=en)把时间、重复频率和修改入口放在一起。

先展示实际排程与服务端返回的下次时间，区分已排程、暂停、已过一次性时间和目标完成。再补新建、修改、改期与取消排程。保持默认手动，不因打开编辑器或修改里程碑启动任务。[本地日期时间控件](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/datetime-local)不提供时区，必须让用户看清以哪个时区为准。按现有[调度规则](../server/src/services/personalAgentSchedule.ts)检查跨日、夏令时跳过和回拨，重复时刻不触发两次。具体交互和失效版本的处理在实现前补充。

### R2-04a 看清下一次执行

带有描述的目标在[列表和详情](../client-heroui/src/components/PersonalAgentGoals.tsx)里都看不到执行时间。[领取任务的事务](../server/src/repositories/postgresStore.ts)会清空单次目标的 `nextRunAt`，保留 `enabled` 和 `runAt`。提前手动启动同样会清空下次时间，因此不能用开关或日期推断上次是否成功。

- 定时目标的列表副标题显示频率、当地时间和时区。周日编号为 0。详情保留完整描述与里程碑，在同一区域说明下次执行。按[按钮说明](https://www.w3.org/WAI/ARIA/apg/patterns/button/)关联副标题，保留标题和原有键盘操作。手动目标不展示默认的 09:00 UTC。
- [明确指定目标时区](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat/DateTimeFormat)显示带年份的日期。一次性时间来自 `runAt`，重复计划显示设定的钟点，下次时间取服务端 `nextRunAt`。保留原始时间戳供机器读取。单次计划时间与下次时间相同只显示一次。设备时区和目标时区跨日、跨年时结果不变。
- 已完成优先于暂停，均不预告下一次。暂停且单次时间已过时指出需改期。已到点但仍有 `nextRunAt` 时显示等待执行。已启用的单次目标没有 `nextRunAt` 时显示无后续安排，包含提前领取、上次执行失败两种情形。刷新时按新快照更新。查看、切换、关闭不写入也不启动任务。以五语和三种屏宽核对列表、详情、无障碍描述与请求数。

- 印地语、日语和韩语详情仍出现英文状态和“Plan next steps”，[语言资源](../client-heroui/src/utils/i18n.ts)中创建和打开目标的控件也沿用英文。补齐目标页这组操作和无障碍名称，保留用户原文和数据中的类别标识。周几按语言习惯表达。手机实测原始时区标识占用整行，采用本地化的通用时区名，保留准确的时区标识供核对。

### R2-04b 新建与改期的时间边界

实测柏林 2027 年 10 月 31 日 02:30，现有日历控件换算为 01:30 UTC，重复任务选中 00:30 UTC。目标新设时间应与服务端及 [RFC 5545 的重叠时间约定](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.3.5)一致，选择第一次。单次输入不存在的当地时间时就地提示改选，重复任务延续跳过规则。无关编辑保留原始瞬间，包括秒、毫秒和已明确选定的偏移。此项只约束目标，不改变日历事件。编辑时保留打开时的版本与草稿，另一台设备改动或已领取后不得静默覆盖。取消未来排程只切回手动，不能暂停正在执行的任务。

#### 交互与写入

旧版新建请求始终为手动，暂停的单次任务到期后直接恢复会收到 400。用[保存逻辑](../server/src/services/personalAgentGoals.ts)重放两种情形，提前执行后暂停、上次完成后改到未来再暂停，两者会得到完全相同的记录。另一个反例是只修改时区别名也会把已领取的单次任务重新排入队列。

- 新建默认手动。切换到单次、每天或每周才显示时间和时区，单次多选日期，每周多选星期几。时区默认取设备，已有定时目标保留保存值。[浏览器时区列表](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/supportedValuesOf)提供选项，不能据此排除 UTC 或已保存的别名。使用可键盘操作的选择器和日期时间控件。定时执行前说明关闭页面后仍会运行。
- 在原详情内设置或更改时间，避免弹窗套弹窗。完成的目标不可改期。暂停的单次目标先核对时刻，再明确保存并启用，过期日期不能提交。对已领取的单次任务，重新排期须改到新的未来时刻。后端同一绝对时刻只改无关字段、时区或备用时间不得重新排期，仍保留明确恢复、改到新时刻及切换模式的语义。切回手动只提交执行模式与版本。
- 打开、切换、返回、校验失败均不写入。新建仅一次 POST，改期只 PATCH 排程字段和打开时的版本，按需启用，绝不调用立即执行、取消任务或删除。以返回的下次时间更新。网络失败可原稿重试。版本变更或 [409 冲突](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.10)保留输入，禁止自动覆盖，返回后可按新版本重新打开。切换目标或账号不得串用草稿。保存前请求的旧快照晚到，不能撤销刚保存的状态。
- 验收四种模式、周日、跨年、回拨与跳时、过期改期、停止未来执行、冲突和重复提交。对照原始请求与隔离服务端读回结果。所有定时样本使用未来时间或纯模拟时钟，禁止启动外部执行器。

## R2-05 找回旧对话和保存多行记忆

41 条侧聊时初始仅显示 20 条，当前第 41 条不可见。第 20 条改名期间另一台设备更新列表会把输入框挤掉。核对活动和归档的标题检索、按编号打开、刷新后的焦点及跨账号清理。

新增记忆粘贴三行行程后换行丢失，已有记忆却能编辑多行。用[多行输入](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/textarea)保留正文，只从第一行取自动标题。校验 199 个汉字后接非基本平面字符时的[字符串完整性](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/isWellFormed)，重名与失败保留输入。以提交和读回的内容验收。

界面统一检查 320、390、1280 像素，五种语言。遵循[上一轮的界面要求](personal-agent-24h-spec.zh.md#pa-07--让布局说明操作)。在同一份合成数据下比较，不省略身份、费用、权限、格式、删除影响与无障碍名称。
