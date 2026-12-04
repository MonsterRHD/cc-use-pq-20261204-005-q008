# q008 限定镜像许可迁移核对报告（合成摘要）

- 运行时间：2026-12-04T12:51:27.699Z
- 旧镜像 `OLD=aaaaaaaaaaaaaaaa…`；接替镜像 `NEW=dddddddddddddddd…`
- 公开等价输入 `local=bbbbbbbbbbbbbbbb…`；未证明受控输入 `vault=eeeeeeeeeeeeeeee…`

## 核对结论

- ✅ **roster-images** 名册同时登记旧、新合成镜像
- ✅ **plans-pin-old-image** 两个方案都只认提交时写下的 OLD 摘要
- ✅ **credentials-issued** 四个旧画像凭据已签发
- ✅ **equivalence-approved** 独立复核人登记等价批准
- ✅ **reissue-new-credential** 等价范围内预约取得 NEW 画像新凭据
- ✅ **reissue-proof-differs** 新凭据摘要与旧凭据不同，输入与隔离画像其余字段一致
- ✅ **old-credential-superseded** 原凭据标记替代并指向新凭据，容量随之释放
- ✅ **deny-ctl-equivalence** 受控输入条件未获等价证明时拒绝改发
- ✅ **ctl-request-still-waiting** 无依据请求的旧凭据仍为 reserved，未被改写
- ✅ **retirement-recorded** 旧镜像淘汰已登记并给出影响范围
- ✅ **retirement-scope** 淘汰时点：两个已启动旧工作区继续，受控待启用请求仍在等待，已改发凭据不计入
- ✅ **deny-new-old-reservation** 淘汰后不得再用 OLD 方案新建预约
- ✅ **risk-exit-clean-after-stop** 停止后的退出观察不要求产物且裁决无差异
- ✅ **risk-stopped-settled** old-risk 以 stopped 结算、无产物释放、退出证据可核
- ✅ **live-exit-accepted** old-live 连续三号退出并附原画像声明的 summary 产物
- ✅ **live-complete-on-old-profile** old-live 以 complete 结算且产物仍是旧组摘要
- ✅ **new-pub-started** 新凭据凭 NEW 画像证明启用
- ✅ **new-pub-own-stream** 新镜像组拥有从 1 连续的自有观察与退出
- ✅ **deny-borrow-old-live-exit** 不得套用 old-live 的旧退出证据清理新组
- ✅ **deny-borrow-old-risk-exit** 不得套用 old-risk 的旧退出证据清理新组
- ✅ **new-pub-settled-own-evidence** 新组以自有退出证据 complete 结算，证据不同于两个旧组
- ✅ **deny-borrow-old-manifest** 不得用旧组产物清单摘要取得新组结果许可
- ✅ **new-result-own-handle** 新组结果按本组结算清单取得可用许可且只含 NEW_ART
- ✅ **deny-stale-ctl-start** 淘汰后旧受控凭据到窗口也不能以 OLD 启用
- ✅ **ctl-awaits-new-approval** 无等价依据请求保持 reserved，等待按 NEW 重新 propose+decide
- ✅ **migration-view** 迁移视图完整列示等价批准、淘汰与改发凭据
- ✅ **host-large-occupancy** large 上仅剩等待新审批的 old-wait-ctl 预留行，无在跑占用
- ✅ **host-small-drained** small 上 old-live 已结算，容量退还
- ✅ **cleanup-queue-empty** 所有已启动工作区均已清理并结算
- ✅ **audit-verified** 流水重放与物化状态一致
- ✅ **invariants-consistent** 跨域引用不变量全部通过

## 被台账拒绝的请求（无等价依据/越界复用）

- 🛡️ `deny-ctl-equivalence` 受控输入条件未获等价证明时拒绝改发 → 期望 `equivalence_missing`，实际 `equivalence_missing`（工作区条件尚无等价依据：input:vault,result_class）
- 🛡️ `deny-new-old-reservation` 淘汰后不得再用 OLD 方案新建预约 → 期望 `image_retired`，实际 `image_retired`（旧镜像已停止接收新任务）
- 🛡️ `deny-borrow-old-live-exit` 不得套用 old-live 的旧退出证据清理新组 → 期望 `cleanup_exit`，实际 `cleanup_exit`（退出证据已变更或不匹配）
- 🛡️ `deny-borrow-old-risk-exit` 不得套用 old-risk 的旧退出证据清理新组 → 期望 `cleanup_exit`，实际 `cleanup_exit`（退出证据已变更或不匹配）
- 🛡️ `deny-borrow-old-manifest` 不得用旧组产物清单摘要取得新组结果许可 → 期望 `result_manifest`，实际 `result_manifest`（摘要未绑定已结算结果）
- 🛡️ `deny-stale-ctl-start` 淘汰后旧受控凭据到窗口也不能以 OLD 启用 → 期望 `image_retired`，实际 `image_retired`（旧镜像已停止接收新任务）

## 关键凭据终态

| 凭据 | 方案 | 主机 | 画像镜像 | 终态 |
| --- | --- | --- | --- | --- |
| new-pub | pub-plan | large | dddddddddddd… | complete |
| old-live | pub-plan | small | aaaaaaaaaaaa… | complete |
| old-risk | ctl-plan | large | aaaaaaaaaaaa… | stopped |
| old-wait-ctl | ctl-plan | large | aaaaaaaaaaaa… | reserved |
| old-wait-eq | pub-plan | large | aaaaaaaaaaaa… | superseded |

审计：verified（through=31）；不变量：consistent。

