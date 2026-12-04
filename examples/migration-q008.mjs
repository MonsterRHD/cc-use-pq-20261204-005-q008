// q008 限定镜像许可迁移（合成摘要，离线办理）。
// 运行：npm run migration
//
// 故事线：
//   OLD（a×64）是待淘汰旧镜像，NEW（d×64）是接替镜像；名册同时登记两者。
//   独立复核人 review-next 批准 eq-pub：仅在 studio 项目、公开输入 local(b×64)、
//   controlled+erasable 主机、summary 结果的工作区条件内，OLD→NEW 可继承原批准。
//   - old-wait-eq（公开输入，待启用）核到等价依据 → 改发新凭据 new-pub（NEW 画像）。
//   - old-wait-ctl（受控输入 vault(e×64) + sealed）不在等价条件内 → 改发被拒，继续等待新审批。
//   - keeper 登记 OLD 淘汰：此后任何 OLD 新预约/旧凭据启用都被 image_retired 拒绝。
//   - 已启动的 old-live（OLD，公开实验）按原画像完成观察/清理/结算（complete）。
//   - 已启动的 old-risk（OLD，受控用途）事后被判定不再安全 → stop-run 按该运行停止，
//     补交退出证据、独立清理并结算为 stopped，退出证据保留。
//   - 新镜像组 new-pub 用自己的 1/2/3 号观察与 NEW_ART 完成结算；
//     套用 old-live / old-risk 的旧退出证据清理、套用旧产物摘要复核均被拒绝。
//
// 产物：q008-evidence/migration.sqlite（流水台账，*.sqlite* 已被 git 忽略）
//       q008-evidence/migration-report.json / .md（本次核对报告）

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { Ledger } from '../storage/ledger.mjs';
import { query } from '../report/queries.mjs';
import { consistency } from '../report/invariants.mjs';
import { canonical, hash } from '../policy/values.mjs';
import { at, artifact, proposal, roster, reserve, observation, finish, source } from './data.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const evidenceDir = join(here, '..', 'q008-evidence');
const dbPath = join(evidenceDir, 'migration.sqlite');

const OLD = 'a'.repeat(64);          // 旧镜像（与 examples/data 的 image 一致）
const NEW = 'd'.repeat(64);          // 合成接替镜像
const VAULT = 'e'.repeat(64);        // 尚未在新镜像上充分证明的受控输入卷摘要
const NEW_ART = { id: 'summary', digest: '2'.repeat(64), bytes: 176 };
const EQ_ID = 'eq-pub';

mkdirSync(evidenceDir, { recursive: true });
for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });

const people = roster();
for (const host of people.hosts) host.images = [OLD, NEW];

const ledger = new Ledger(dbPath);
const events = [];
const probes = [];
const checks = [];

function check(id, name, condition, detail = null) {
  assert.ok(condition, `${id} ${name}`);
  checks.push({ id, name, ok: true, detail });
}

function record(request, actor, tick, input) {
  const out = ledger.record({ request, actor, at: at(tick), input });
  events.push({ position: out.position, request, actor, kind: input.kind, at: at(tick), result: out.result });
  return out.result;
}

// 预期被台账拒绝的请求：不落流水，只记录核对到的错误码与信息。
function probe(id, name, request, actor, tick, input, expectedCode) {
  try {
    record(request, actor, tick, input);
    throw new assert.AssertionError({ message: `${id}: 预期拒绝 ${expectedCode}，但请求被受理` });
  } catch (error) {
    if (error instanceof assert.AssertionError && error.message.includes('预期拒绝')) throw error;
    const ok = error.code === expectedCode;
    probes.push({ id, name, request, actor, at: at(tick), expected: expectedCode,
      actual: error.code ?? 'failed', message: error.message ?? String(error), ok });
    check(id, name, ok, { expected: expectedCode, actual: error.code });
    return error;
  }
}

function view(viewName, input, tick, actor = 'auditor') {
  return ledger.transaction(() => query(ledger.read(), actor, { view: viewName, input }, at(tick)));
}

function traceOf(runId, tick) {
  return view('trace', { run: runId }, tick);
}

try {
  // ---- 0. 名册：合成站点，三台主机均登记 OLD 与 NEW ----
  record('q008-init', 'auditor', 0, { kind: 'init', roster: people });
  check('roster-images', '名册同时登记旧、新合成镜像',
    people.hosts.every((h) => h.images.includes(OLD) && h.images.includes(NEW)),
    { hosts: people.hosts.map((h) => ({ id: h.id, images: h.images })) });

  // ---- 1. 两个旧镜像方案：公开等价条件 / 受控未证明条件 ----
  // 台账中 propose 的请求代号即方案编号，因此直接使用 pub-plan / ctl-plan。
  const pubPlan = record('pub-plan', 'designer', 1, proposal());
  record('approve-pub-plan', 'review', 2, {
    kind: 'decide', plan: pubPlan.id, fingerprint: pubPlan.fingerprint,
    decision: 'approve', until: at(200), note: '旧镜像公开输入实验，原批准有效',
  });
  const ctlPlan = record('ctl-plan', 'designer', 3, proposal({
    title: '受控输入上的镜像对照（新镜像尚未充分证明）',
    inputs: [{ id: 'vault', digest: VAULT, class: 'controlled', readOnly: true }],
    resultClass: 'sealed', outputs: ['sealed'],
  }));
  record('approve-ctl-plan', 'review', 4, {
    kind: 'decide', plan: ctlPlan.id, fingerprint: ctlPlan.fingerprint,
    decision: 'approve', until: at(200), note: '旧镜像受控实验的原批准',
  });
  check('plans-pin-old-image', '两个方案都只认提交时写下的 OLD 摘要',
    ledger.read().plans['pub-plan'].manifest.image === OLD &&
    ledger.read().plans['ctl-plan'].manifest.image === OLD);

  // ---- 2. 旧镜像时代的四类凭据 ----
  const oldLive = record('old-live', 'desk', 5, reserve('pub-plan', 'small', 6));
  const oldRisk = record('old-risk', 'desk', 5, reserve('ctl-plan', 'large', 8));
  record('start-old-live', 'desk', 6, { kind: 'start', run: oldLive.id, profile: oldLive.profile });
  record('start-old-risk', 'desk', 8, { kind: 'start', run: oldRisk.id, profile: oldRisk.profile });
  const waitEq = record('old-wait-eq', 'desk', 9, reserve('pub-plan', 'large', 30));
  const waitCtl = record('old-wait-ctl', 'desk', 9, reserve('ctl-plan', 'large', 50));
  check('credentials-issued', '四个旧画像凭据已签发',
    [oldLive.id, oldRisk.id, waitEq.id, waitCtl.id].every((id) => ledger.read().runs[id]));

  record('obs-old-live-1', 'observer', 10, observation(oldLive, 1, 7));
  record('obs-old-risk-1', 'observer', 10, observation(oldRisk, 1, 9));

  // ---- 3. 独立人员批准 OLD→NEW 的有限等价条件 ----
  const eq = record(EQ_ID, 'review-next', 11, {
    kind: 'image-equivalence', oldImage: OLD, newImage: NEW,
    scope: { projects: ['studio'] },
    conditions: {
      inputs: [{ id: 'local', digest: source, class: 'public' }],
      hostClasses: ['controlled'], erasable: true, resultClasses: ['summary'],
    },
    until: at(200), note: '独立复核：公开只读输入、受控可擦除主机、summary 结果条件下两镜像等价，可继承原批准',
  });
  check('equivalence-approved', '独立复核人登记等价批准', eq.status === 'approved' && eq.by === 'review-next');

  // ---- 4. 核到等价条件的待启用预约：改发新凭据 ----
  const newPub = record('new-pub', 'desk', 12, {
    kind: 'reissue-image', run: waitEq.id, equivalence: EQ_ID, start: at(30),
  });
  check('reissue-new-credential', '等价范围内预约取得 NEW 画像新凭据',
    newPub.status === 'reissued' && newPub.id === 'new-pub' && newPub.image === NEW &&
    newPub.profile.image === NEW && hash(newPub.profile) === newPub.proof &&
    newPub.from === 'old-wait-eq' && newPub.inheritedPlan === 'pub-plan',
    { newProof: newPub.proof, oldProof: waitEq.proof, sameInputs: canonical(newPub.profile.inputs) === canonical(waitEq.profile.inputs) });
  check('reissue-proof-differs', '新凭据摘要与旧凭据不同，输入与隔离画像其余字段一致',
    newPub.proof !== waitEq.proof &&
    newPub.profile.network === waitEq.profile.network &&
    newPub.profile.privileges === waitEq.profile.privileges &&
    newPub.profile.scratch === waitEq.profile.scratch &&
    canonical(newPub.profile.resources) === canonical(waitEq.profile.resources));
  const supersededView = view('run', { run: waitEq.id }, 12);
  check('old-credential-superseded', '原凭据标记替代并指向新凭据，容量随之释放',
    supersededView.status === 'superseded' && supersededView.superseded.to === 'new-pub');

  // ---- 5. 无等价依据的受控请求：拒绝改发，继续等待新审批 ----
  probe('deny-ctl-equivalence', '受控输入条件未获等价证明时拒绝改发',
    'probe-reissue-ctl', 'desk', 12,
    { kind: 'reissue-image', run: waitCtl.id, equivalence: EQ_ID, start: at(50) },
    'equivalence_missing');
  const waitCtlViewAt12 = view('run', { run: waitCtl.id }, 12);
  check('ctl-request-still-waiting', '无依据请求的旧凭据仍为 reserved，未被改写',
    waitCtlViewAt12.status === 'reserved' && waitCtlViewAt12.proof === waitCtl.proof &&
    waitCtlViewAt12.migration === null);

  // ---- 6. 维护员办理 OLD 淘汰：停止接收新任务 ----
  const retired = record('retire-old', 'keeper', 13, {
    kind: 'retire-image', image: OLD, replacement: NEW,
    reason: '维护员淘汰旧镜像版本；仅 eq-pub 列明条件内由新镜像承接',
  });
  check('retirement-recorded', '旧镜像淘汰已登记并给出影响范围',
    retired.status === 'retired' && retired.by === 'keeper' && retired.replacement === NEW,
    retired.affected);
  check('retirement-scope', '淘汰时点：两个已启动旧工作区继续，受控待启用请求仍在等待，已改发凭据不计入',
    JSON.stringify(retired.affected.started) === JSON.stringify(['old-live', 'old-risk']) &&
    JSON.stringify(retired.affected.waiting) === JSON.stringify(['old-wait-ctl']) &&
    JSON.stringify(retired.affected.superseded) === JSON.stringify(['old-wait-eq']));

  probe('deny-new-old-reservation', '淘汰后不得再用 OLD 方案新建预约',
    'probe-book-old', 'desk', 21, reserve('pub-plan', 'large', 40), 'image_retired');

  // ---- 7. 已启动旧工作区之一：事后发现用途不再安全，按具体运行范围停止并保留退出证据 ----
  record('stop-old-risk', 'review', 14, {
    kind: 'stop-run', run: oldRisk.id, note: '复核发现旧镜像上该受控用途也不再安全，仅停止 old-risk 本运行',
  });
  const riskExit = record('obs-old-risk-2', 'observer', 15, finish(oldRisk, 2, 15, []));
  check('risk-exit-clean-after-stop', '停止后的退出观察不要求产物且裁决无差异',
    riskExit.added[0] && riskExit.added[0].reasons.length === 0);
  record('obs-old-live-2', 'observer', 15, observation(oldLive, 2, 12));
  const riskTrace = traceOf(oldRisk.id, 16);
  const riskClean = record('clean-old-risk', 'keeper-next', 16, {
    kind: 'cleanup', run: oldRisk.id, evidence: riskTrace.verifiedExit, observed: at(16),
    wipe: 'complete', note: '按旧画像完成观察与完整擦除，退出证据留存',
  });
  const riskClose = record('close-old-risk', 'review', 17, {
    kind: 'close', run: oldRisk.id, note: '按具体运行范围停止，退出证据保留供审计',
  });
  check('risk-stopped-settled', 'old-risk 以 stopped 结算、无产物释放、退出证据可核',
    riskClose.status === 'stopped' && riskClose.artifacts.length === 0 &&
    view('run', { run: oldRisk.id }, 17).closed.exit === riskClean.exit &&
    riskTrace.verifiedExit === riskClean.exit,
    { exitEvidence: riskClean.exit });

  // ---- 8. 另一个已启动旧工作区：按原画像走完观察、清理、正常结算（旧镜像真实退出） ----
  const liveExit = record('obs-old-live-3', 'observer', 18, finish(oldLive, 3, 18, [artifact]));
  check('live-exit-accepted', 'old-live 连续三号退出并附原画像声明的 summary 产物',
    liveExit.through === 3 && liveExit.added[0].reasons.length === 0);
  const liveTrace = traceOf(oldLive.id, 19);
  const liveClean = record('clean-old-live', 'keeper', 19, {
    kind: 'cleanup', run: oldLive.id, evidence: liveTrace.verifiedExit, observed: at(19),
    wipe: 'complete', note: '旧镜像工作区按提交时原画像完成清理',
  });
  const liveClose = record('close-old-live', 'review', 20, {
    kind: 'close', run: oldLive.id, note: '旧镜像环境证据按原画像结算，不改挂新镜像',
  });
  check('live-complete-on-old-profile', 'old-live 以 complete 结算且产物仍是旧组摘要',
    liveClose.status === 'complete' && canonical(liveClose.artifacts) === canonical([artifact]) &&
    view('run', { run: oldLive.id }, 20).proof === oldLive.proof &&
    traceOf(oldLive.id, 20).timeline.find((e) => e.kind === 'reservation').image === OLD,
    { exitEvidence: liveClean.exit, artifacts: liveClose.artifacts });

  // ---- 9. 新镜像组启用并以本组自有观察完成结算 ----
  const startedNew = record('start-new-pub', 'desk', 30, { kind: 'start', run: newPub.id, profile: newPub.profile });
  check('new-pub-started', '新凭据凭 NEW 画像证明启用', startedNew.status === 'running');
  record('obs-new-pub-1', 'observer', 32, observation(newPub, 1, 32));
  record('obs-new-pub-2', 'observer', 34, observation(newPub, 2, 34));
  const newExit = record('obs-new-pub-3', 'observer', 36, finish(newPub, 3, 36, [NEW_ART]));
  check('new-pub-own-stream', '新镜像组拥有从 1 连续的自有观察与退出',
    newExit.through === 3 && newExit.added[0].reasons.length === 0);

  // 任一组旧观察的退出证据都不能为新凭据办理清理。
  probe('deny-borrow-old-live-exit', '不得套用 old-live 的旧退出证据清理新组',
    'probe-cross-live', 'keeper', 37,
    { kind: 'cleanup', run: newPub.id, evidence: liveClean.exit, observed: at(37), wipe: 'complete', note: '套用旧组证据' },
    'cleanup_exit');
  probe('deny-borrow-old-risk-exit', '不得套用 old-risk 的旧退出证据清理新组',
    'probe-cross-risk', 'keeper', 37,
    { kind: 'cleanup', run: newPub.id, evidence: riskClean.exit, observed: at(37), wipe: 'complete', note: '套用停止组证据' },
    'cleanup_exit');

  const newTrace = traceOf(newPub.id, 37);
  const newClean = record('clean-new-pub', 'keeper-next', 37, {
    kind: 'cleanup', run: newPub.id, evidence: newTrace.verifiedExit, observed: at(37),
    wipe: 'complete', note: '新镜像组以本组退出证据独立清理',
  });
  const newClose = record('close-new-pub', 'review', 38, {
    kind: 'close', run: newPub.id, note: '新镜像等价条件内实验，按本组观察结算',
  });
  check('new-pub-settled-own-evidence', '新组以自有退出证据 complete 结算，证据不同于两个旧组',
    newClose.status === 'complete' && canonical(newClose.artifacts) === canonical([NEW_ART]) &&
    newClean.exit === newTrace.verifiedExit &&
    newClean.exit !== liveClean.exit && newClean.exit !== riskClean.exit,
    { exitEvidence: newClean.exit, artifacts: newClose.artifacts });

  // 旧组产物清单摘要也不能用于新组结果复核。
  probe('deny-borrow-old-manifest', '不得用旧组产物清单摘要取得新组结果许可',
    'probe-borrow-manifest', 'review', 39,
    { kind: 'review-result', run: newPub.id, manifest: hash([artifact]),
      decision: 'allow', until: at(60), reason: '套用旧组清单' },
    'result_manifest');
  record('publish-new-result', 'review', 39, {
    kind: 'review-result', run: newPub.id, manifest: hash(newClose.artifacts),
    decision: 'allow', until: at(60), reason: '等价条件内新镜像本组摘要，独立复核允许',
  });
  const newResult = view('result', { run: newPub.id }, 40, 'designer');
  check('new-result-own-handle', '新组结果按本组结算清单取得可用许可且只含 NEW_ART',
    newResult.status === 'available' && canonical(newResult.items) === canonical([NEW_ART]));

  // ---- 10. 尚无等价依据的受控请求：窗口到达后仍不能以 OLD 启用，继续等待新审批 ----
  probe('deny-stale-ctl-start', '淘汰后旧受控凭据到窗口也不能以 OLD 启用',
    'probe-start-wait-ctl', 'desk', 50,
    { kind: 'start', run: waitCtl.id, profile: waitCtl.profile }, 'image_retired');
  const ctlFinal = view('run', { run: waitCtl.id }, 51);
  check('ctl-awaits-new-approval', '无等价依据请求保持 reserved，等待按 NEW 重新 propose+decide',
    ctlFinal.status === 'reserved', { status: ctlFinal.status, proof: ctlFinal.proof });

  // ---- 11. 项目内核对：迁移视图、主机占用、清理队列、审计与不变量 ----
  const migration = view('migration', {}, 51);
  check('migration-view', '迁移视图完整列示等价批准、淘汰与改发凭据',
    migration.equivalences.length === 1 && migration.retirements.length === 1 &&
    migration.credentials.some((c) => c.id === 'new-pub' && c.image === NEW) &&
    migration.credentials.some((c) => c.id === 'old-wait-eq' && c.superseded.to === 'new-pub'));
  const hostLarge = view('host', { host: 'large' }, 51);
  check('host-large-occupancy', 'large 上仅剩等待新审批的 old-wait-ctl 预留行，无在跑占用',
    hostLarge.rows.map((r) => r.id).sort().join(',') === 'old-wait-ctl' &&
    hostLarge.rows[0].status === 'reserved' && hostLarge.totals.cores === 0,
    { totals: hostLarge.totals, rows: hostLarge.rows });
  const hostSmall = view('host', { host: 'small' }, 51);
  check('host-small-drained', 'small 上 old-live 已结算，容量退还',
    hostSmall.rows.length === 0 && hostSmall.totals.cores === 0);
  const queue = view('cleanup-queue', { project: 'studio' }, 51);
  check('cleanup-queue-empty', '所有已启动工作区均已清理并结算', queue.items.length === 0, queue.totals);

  const audit = ledger.audit('auditor');
  const invariant = consistency(ledger.read(), 'auditor', { head: audit.head });
  check('audit-verified', '流水重放与物化状态一致', audit.status === 'verified', { through: audit.through, head: audit.head });
  check('invariants-consistent', '跨域引用不变量全部通过', invariant.status === 'consistent' && invariant.issues.length === 0,
    { runs: invariant.runs, cases: invariant.cases, issues: invariant.issues });

  const report = {
    schema: 'q008-image-migration-report/1',
    generatedAt: new Date().toISOString(),
    scenario: '限定镜像许可迁移（合成摘要）',
    site: people.site,
    timeBase: '2026-12-04T01:00:00Z 起的分钟刻度（at(tick)）',
    digests: { OLD, NEW, publicInput: source, controlledInput: VAULT, oldArtifact: artifact.digest, newArtifact: NEW_ART.digest },
    actors: { equivalenceApprover: 'review-next', retirement: 'keeper', reissue: 'desk', stop: 'review',
      observer: 'observer', cleanupLive: 'keeper', cleanupRiskAndNew: 'keeper-next',
      closeAndResultReview: 'review' },
    checks, probes, events,
    final: {
      migration,
      runs: Object.fromEntries(Object.values(ledger.read().runs).map((r) => [r.id, {
        plan: r.plan, host: r.host, image: r.profile.image, proof: r.proof,
        started: Boolean(r.started), stopRequested: r.stopRequested,
        stoppedBy: r.stopDetail?.by ?? null,
        superseded: r.superseded ?? null, migration: r.migration ?? null,
        cleanup: r.cleanup ? { by: r.cleanup.by, exit: r.cleanup.exit } : null,
        closed: r.closed ? { outcome: r.closed.outcome, by: r.closed.by, exit: r.closed.exit,
          artifacts: r.closed.artifacts } : null,
      }])),
      hostLarge: { totals: hostLarge.totals, rows: hostLarge.rows },
      hostSmall: { totals: hostSmall.totals, rows: hostSmall.rows },
      newResult, audit, invariant,
    },
  };

  writeFileSync(join(evidenceDir, 'migration-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  const md = [
    '# q008 限定镜像许可迁移核对报告（合成摘要）',
    '',
    `- 运行时间：${report.generatedAt}`,
    `- 旧镜像 \`OLD=${OLD.slice(0, 16)}…\`；接替镜像 \`NEW=${NEW.slice(0, 16)}…\``,
    `- 公开等价输入 \`local=${source.slice(0, 16)}…\`；未证明受控输入 \`vault=${VAULT.slice(0, 16)}…\``,
    '',
    '## 核对结论',
    '',
    ...checks.map((c) => `- ✅ **${c.id}** ${c.name}`),
    '',
    '## 被台账拒绝的请求（无等价依据/越界复用）',
    '',
    ...probes.map((p) => `- ${p.ok ? '🛡️' : '❌'} \`${p.id}\` ${p.name} → 期望 \`${p.expected}\`，实际 \`${p.actual}\`（${p.message}）`),
    '',
    '## 关键凭据终态',
    '',
    '| 凭据 | 方案 | 主机 | 画像镜像 | 终态 |',
    '| --- | --- | --- | --- | --- |',
    ...Object.entries(report.final.runs).map(([id, r]) =>
      `| ${id} | ${r.plan} | ${r.host} | ${r.image.slice(0, 12)}… | ${r.closed ? r.closed.outcome : r.superseded ? 'superseded' : r.started ? 'running' : 'reserved'} |`),
    '',
    `审计：${audit.status}（through=${audit.through}）；不变量：${invariant.status}。`,
    '',
  ].join('\n');
  writeFileSync(join(evidenceDir, 'migration-report.md'), md + '\n', 'utf8');

  console.log(JSON.stringify({
    ok: true, checks: checks.length, probes: probes.length, events: events.length,
    audit: audit.status, invariants: invariant.status,
    report: 'q008-evidence/migration-report.json', database: 'q008-evidence/migration.sqlite',
    verified: {
      reissued: newPub.id, newImage: NEW,
      oldExit: { live: liveClose.status, risk: riskClose.status },
      noBasisRequest: waitCtl.id, denial: probes.find((p) => p.id === 'deny-ctl-equivalence').actual,
      crossUseBlocked: probes.filter((p) => p.ok && p.id.startsWith('deny-borrow')).map((p) => p.actual),
    },
  }, null, 2));
  ledger.close();
} catch (error) {
  ledger.close();
  console.error(JSON.stringify({ ok: false, code: error.code ?? 'failed', message: error.message, stack: error.stack }));
  process.exitCode = 1;
}
