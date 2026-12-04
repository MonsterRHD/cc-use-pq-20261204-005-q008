import { compatible, runOf } from './runs.mjs';
import { planOf, usablePlan } from './plans.mjs';
import { checkCapacity, requireCapacity } from './capacity.mjs';
import { operationalProfile } from '../policy/manifest.mjs';
import { auditor, hostOf, member } from '../policy/roster.mjs';
import { decodeEquivalence, uncoveredConditions } from '../policy/images.mjs';
import { code, compare, digest, ensure, hash, own, shape, text, time } from '../policy/values.mjs';

// 镜像许可迁移：
// 1) image-equivalence 由独立复核人登记旧/新镜像可继承原批准的工作区条件；
// 2) retire-image 由现场保管人宣告旧镜像停止接收新任务（不影响已启动工作区）；
// 3) reissue-image 仅对核到等价条件的待启用预约改发新画像凭据，原凭据标记替代。
// 任何环节都不回写旧方案镜像或旧工作区画像，旧观察只属于原运行。

export function approveEquivalence(state, id, actor, raw, now) {
  const grant = decodeEquivalence(raw, state);
  ensure(!own(state.equivalences, id), 'equivalence_exists', '等价批准编号已登记');
  for (const projectId of grant.scope.projects) {
    member(state, actor, 'reviewer', projectId);
  }
  const record = {
    id, request: id, ...grant, by: actor, at: now,
  };
  state.equivalences[id] = record;
  return {
    id, status: 'approved', oldImage: grant.oldImage, newImage: grant.newImage,
    projects: grant.scope.projects, conditions: grant.conditions, until: grant.until,
    by: actor, at: now,
  };
}

function custodianForImageHosts(state, actor, image) {
  const hosts = Object.values(state.roster.hosts).filter((host) => host.images.includes(image));
  ensure(hosts.length > 0, 'image_unknown', '名册中没有主机获准该镜像摘要');
  for (const host of hosts) {
    for (const projectId of Object.keys(state.roster.projects)) {
      member(state, actor, 'custodian', projectId, host.id);
    }
  }
  return hosts;
}

export function retireImage(state, id, actor, raw, now) {
  shape(raw, ['kind', 'image', 'replacement', 'reason']);
  const image = digest(raw.image);
  ensure(!own(state.imageRetirements, image), 'retirement_exists', '该镜像已登记淘汰');
  const replacement = raw.replacement === null ? null : digest(raw.replacement);
  if (replacement !== null) {
    ensure(replacement !== image, 'retirement_pair', '接替镜像不能与被淘汰镜像相同');
    ensure(Object.values(state.roster.hosts).some((host) => host.images.includes(replacement)),
      'host_policy', '接替镜像尚未在任何主机登记获准');
  }
  const reason = text(raw.reason, '淘汰原因');
  custodianForImageHosts(state, actor, image);
  const affected = { started: [], waiting: [], superseded: [] };
  for (const run of Object.values(state.runs)) {
    if (run.profile.image !== image || run.closed || run.cancelled) continue;
    if (run.superseded) affected.superseded.push(run.id);
    else if (run.started) affected.started.push(run.id);
    else if (run.end > now) affected.waiting.push(run.id);
  }
  // 输出顺序必须与投影重载后的键序无关，保证流水重放结论一致。
  for (const key of Object.keys(affected)) affected[key].sort(compare);
  state.imageRetirements[image] = {
    image, replacement, request: id, by: actor, at: now, reason, affected,
  };
  return { image, status: 'retired', replacement, at: now, by: actor, reason, affected };
}

export function reissueCredential(state, id, actor, raw, now) {
  shape(raw, ['kind', 'run', 'equivalence', 'start']);
  ensure(!own(state.runs, id), 'run_exists', '改发凭据编号已被占用');
  const old = runOf(state, raw.run);
  member(state, actor, 'operator', old.project, old.host);
  ensure(actor === old.operator, 'credential_owner', '只有原预约人可以申请改发凭据');
  ensure(!old.started, 'reissue_started', '已启动工作区须按原画像完成，不能改发新镜像');
  ensure(!old.cancelled && !old.closed && !old.superseded,
    'credential_unavailable', '原预约已取消、结算或已改发');
  const eqId = code(raw.equivalence, '等价批准');
  const eq = own(state.equivalences, eqId);
  ensure(eq, 'equivalence_missing', '找不到已登记的镜像等价批准');
  ensure(now <= eq.until, 'equivalence_period', '等价批准已过有效时段');
  const task = planOf(state, old.plan);
  const host = hostOf(state, old.host);
  ensure(task.manifest.image === eq.oldImage, 'equivalence_pair',
    '等价批准的旧镜像与方案提交摘要不一致');
  const missing = uncoveredConditions(eq, task.manifest, host);
  ensure(!missing.length, 'equivalence_missing',
    '工作区条件尚无等价依据：' + missing.join(','));
  const start = time(raw.start);
  const end = start + task.manifest.minutes * 60_000;
  ensure(start >= now && start <= now + 24 * 60 * 60_000, 'reservation_window', '改发时间超出可预约范围');
  ensure(usablePlan(task, start, end), 'approval_window', '改发窗口不在原批准的有效时段内');
  const nextManifest = { ...task.manifest, image: eq.newImage };
  // 先把原凭据标记替代以释放其预约容量；后续校验失败会随事务回滚，状态不落库。
  old.superseded = { by: actor, at: now, to: id, equivalence: eq.id };
  const effectiveTask = { ...task, manifest: nextManifest };
  // 新画像仍须通过主机镜像登记、淘汰、输入停用与隔离条件校验。
  compatible(state, effectiveTask, host);
  requireCapacity(checkCapacity(state, task, host, start, end, now, id));
  const profile = operationalProfile(effectiveTask, host, id);
  const record = {
    id, plan: task.id, project: task.manifest.project, host: host.id, operator: actor,
    start, end, resources: task.manifest.workingSet, profile, proof: hash(profile),
    created: now, started: null, observations: {}, accepted: 0, highest: 0,
    stopRequested: null, stopDetail: null, cancelled: null, cleanup: null, closed: null, case: null,
    migration: { equivalence: eq.id, from: old.id, oldImage: eq.oldImage, image: eq.newImage, at: now, by: actor },
  };
  state.runs[id] = record;
  return {
    id, status: 'reissued', from: old.id, equivalence: eq.id, inheritedPlan: task.id,
    image: eq.newImage, start, end, profile, proof: record.proof,
  };
}

export function migrationReport(state, actor, raw) {
  shape(raw, [], ['image']);
  auditor(state, actor);
  const image = raw.image === undefined ? null : digest(raw.image);
  const equivalences = Object.values(state.equivalences)
    .filter((item) => !image || item.oldImage === image || item.newImage === image)
    .map((item) => ({ ...item, scope: { ...item.scope }, conditions: { ...item.conditions,
      inputs: item.conditions.inputs.map((input) => ({ ...input })) } }))
    .sort((a, b) => compare(a.id, b.id));
  const retirements = Object.values(state.imageRetirements)
    .filter((item) => !image || item.image === image)
    .map((item) => ({ ...item, affected: { ...item.affected,
      started: [...item.affected.started], waiting: [...item.affected.waiting],
      superseded: [...item.affected.superseded] } }))
    .sort((a, b) => compare(a.image, b.image));
  const credentials = Object.values(state.runs)
    .filter((run) => run.migration || run.superseded)
    .filter((run) => !image || run.profile.image === image)
    .map((run) => ({
      id: run.id, plan: run.plan, project: run.project, host: run.host,
      image: run.profile.image, proof: run.proof,
      start: run.start, end: run.end, started: Boolean(run.started),
      closed: run.closed ? { outcome: run.closed.outcome, at: run.closed.at, exit: run.closed.exit } : null,
      cancelled: run.cancelled?.reason ?? null,
      stopRequested: run.stopRequested, stopDetail: run.stopDetail ?? null,
      superseded: run.superseded ?? null, migration: run.migration ?? null,
    }))
    .sort((a, b) => compare(a.id, b.id));
  return { equivalences, retirements, credentials };
}
