# 实验工作区准入台账

实验室值班人审核哪些实验可以借用隔离主机，以及何时可以把容量交给下一个实验。这个离线工具登记人工批准、主机与项目配额、工作区约束、现场观察和清理。实际主机编排、操作者身份确认和原始证据收集由可信操作环境负责。台账读取结构化摘要，不运行实验、联网或接触真实数据。程序中出现的镜像摘要、产物摘要和人员代号均可用合成数据。

使用 Node.js 22.23.4、内置 SQLite 和 SHA-256。通过 `node cli/workspace.mjs --help` 查看命令，用 `npm test` 跑测试、`npm run build` 核语法、`npm run acceptance` 办一次完整的合成实验、`npm run migration` 办一次 q008 限定镜像许可迁移并在 `q008-evidence/` 生成台账库与核对报告。所有输入时点使用 UTC 毫秒 ISO 格式，结果中的数字时间以 Unix 毫秒表示。JSON 输入可使用文件或 `-`（标准输入）。

## 权限和预约

全站审计员用 `init` 登记 `site`、`projects`、`hosts`、`people`。项目包含 `id`、`title`、`classification`（public 或 controlled）、`limit`（cores、memory、scratch）和 `maxMinutes`。主机含 `id`、`classification`、`capacity`、`erasable` 和获准镜像摘要 `images`。人员有 `id`、`roles`、`projects`、`hosts`。每个项目配置 author、reviewer、operator、observer、custodian、auditor；现场角色绑定主机。名册和台账应由可信人员保管。
`submit` 接受带 `kind` 的业务对象。原编号重试须使用同一身份和同一输入。

| 操作 | 主要字段 | 决定 |
| --- | --- | --- |
| propose | manifest（project、title、image、workingSet、minutes、inputs、resultClass、outputs） | 决定实验方案是否满足项目上限和受控输入要求 |
| decide | plan、fingerprint、decision、until、note | 独立批准具体版本，或退回 |
| reserve | plan、host、start | 在批准时段内同时校验主机和项目容量，签发工作区约束 |
| start | run、profile | 依据现场提交的完整工作区配置重新确认有效资格及容量 |
| cancel | run、note | 由原预约人关闭还未启动的预约 |
| stop-plan | plan、note | 取消待启用，将在用工作区转待停止及清理 |
| restrict-host、clear-host | host 和 reason，或 host、proof（report、runs）、note | 独立办理主机限制与恢复 |
| stop-input、release-input | project、digest、reason，恢复另需 proof | 暂停项目使用指定输入；恢复须有独立依据及旧工作区已结算 |
| image-equivalence | oldImage、newImage、scope.projects、conditions（inputs、hostClasses、erasable、resultClasses）、until、note | 独立复核人批准旧/新镜像在**列明的工作区条件**内可继承原批准；条件外的输入或隔离级别不获依据 |
| retire-image | image、replacement、reason | 现场保管人登记旧镜像停止接收新任务；只拦新预约与旧凭据启用，已启动工作区按原画像继续，返回 started/waiting/superseded 范围 |
| reissue-image | run、equivalence、start | 原预约人对核到等价条件的**待启用**预约改发新画像凭据（新 run、新 proof，继承原方案批准窗口）；原凭据置 superseded 并释放容量；条件不足返回 `equivalence_missing` |
| stop-run | run、note | 复核人按**单个运行范围**停止已启动工作区；仍须按原画像补交退出、独立清理与结算，退出证据保留 |

输入卷只读，字段含 id、digest、class、readOnly。输出项是代号；resultClass 为 summary 或 sealed。受控输入只进已批准的受控项目和可验清理的主机。临时容量按预约窗口校验，已启动工作区未结算期间视为仍占用，即使超过预计结束时间。晚开始不会自动延长预约。

## 现场观察和结算

- `observe` 由其他人员提交 `run`、`number`、`observed`、`profile`（约束摘要）、`event`（snapshot 或 exit）与 `artifacts`（每项包含 id、digest、bytes）。从 1 连续取号。可暂存距连续边界不超过 128 的乱序观察。退出必须最后，只有退出可附结果。锚点可用 `trace` 查询。批量 `observation-file` 指定 run 和 items，一批属于一个工作区及同一观察者，每项省略 kind 和 run。
- `cleanup` 登记 run、evidence（退出摘要）、observed、wipe（complete）及 note。清理人须独立于启动者与退出观察者，且所有观察已连续通过收录。差异需通过 `open-case`（run、summary）及 `resolve-case`（case、evidence、note）办理，差异产物仅留审计线索。由独立复核员用 `close`（run、note）结算。
- `review-result` 针对正常完成的摘要结果，字段为 run、manifest（已结算的排序产物列表的规范 JSON SHA-256）、decision（allow 或 hold）、until、reason。项目人员可查询当前许可的产物摘要。用 `withdraw-result`（run、reason）撤回。输入恢复不自动恢复在停用前出具的旧结果许可。

## 镜像许可迁移

台账只认 `propose` 时写入 manifest 的镜像摘要：工作区画像、启动校验、观察锚点、清理证据和结算全部绑定该画像，迁移不回写任何历史方案或旧运行证据。镜像迁移由三类操作组成：

1. `image-equivalence` 由具备项目复核职责的**独立人员**登记旧/新镜像对，并以结构化 `conditions` 列明可继承原批准的工作区条件（覆盖的输入卷 id/digest/class、主机级别、是否要求可擦除、结果形式）与有效时段。未列入条件的受控输入等情形没有等价依据。
2. `retire-image` 由对所有载有该镜像的主机具备保管职责的人员登记旧镜像淘汰。此后 `compatible` 拒绝一切使用旧镜像的新预约、预览/日历候选和旧凭据启用（`image_retired`）；淘汰不取消、不停止已启动工作区，它们仍按原画像完成观察、清理与结算。淘汰返回当时的 started/waiting/superseded 运行范围。
3. `reissue-image` 由原预约人对**尚未启动**的合法预约申请改发：台账逐条件核对等价批准（项目范围、每个输入、主机隔离、结果形式）、原批准窗口、主机镜像登记、输入停用与容量。通过后签发**新的 run 凭据**（画像镜像换为接替摘要、新 proof，带 `migration` 指针并继承原 plan 批准），原凭据置 `superseded` 并退出容量占用；任一条件无依据即 `equivalence_missing`，原预约保持 reserved，只能按新镜像重新 propose 并经独立 decide。

已启动的旧镜像工作区若事后发现其具体用途不再安全，用 `stop-run` 按单个 run 范围置停止标记；现场仍须补交退出观察（停止后的退出可不带产物）、独立清理，复核结算为 `stopped` 并保留退出证据。接受新镜像的凭据拥有独立的观察序号流与退出证据；用任一组旧运行的退出摘要办理新凭据清理会被 `cleanup_exit` 拒绝，用旧组产物清单申请新组结果复核会被 `result_manifest` 拒绝。

`npm run migration` 用合成摘要（OLD=`a`×64、NEW=`d`×64、受控输入 `vault`=`e`×64）办理一次限定迁移：等价覆盖的公开输入预约改发 `new-pub`；受控输入预约 `old-wait-ctl` 改发被拒并继续等待；`old-live` 按 OLD 画像 complete、`old-risk` 经 `stop-run` 按范围 stopped 并留存退出证据；新组 `new-pub` 以自有观察结算且拒绝两组旧证据套用。脚本在 `q008-evidence/migration.sqlite` 落库，并写出 `migration-report.json`/`migration-report.md`（31 项核对与 6 个被拒请求）；规则覆盖见 `test/migration.test.mjs`。

## 查询和保存

`query` 输入 `{view,input}`。支持 plan、run、runs、host、observations、case、trace、preview、calendar、input-impact、result、utilization、cleanup-queue 和 migration。preview 校验特定预约窗口，calendar 比较可用主机的下一个候选窗口。这两个视图不占用容量。根据项目权限，在 run、observations、trace 和 cleanup-queue 可区分缺失观察、退出、待清理及待结算。`migration` 仅全站审计员可查，列示等价批准、镜像淘汰与改发/替代凭据及其终态。
`as-known` 从明确日志位置重放过去的数据，`log` 分页列出处，`verify-state` 核业务引用的完整性。`audit` 重放批准、预约、观察和清理等操作，并校验流水摘要与物化状态。日志完整时可以用 `rebuild` 恢复物化状态。`archive` 保存受限大小的日志前缀；`restore` 仅写空库，且须用另行保管的检查点 `{position,head}` 核验。摘要可信范围依赖隔离存储和独立保存的检查点。
