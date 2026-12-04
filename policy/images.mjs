import { choose, code, digest, ensure, list, shape, text, time } from './values.mjs';

// 镜像迁移域的纯策略：淘汰登记查询、等价条件解码与覆盖判定。
// 台账只认方案提交时写下的镜像摘要；等价批准只能在显式列明的工作区条件内
// 允许新凭据换用接替镜像，不能改写任何已提交方案或已启动工作区的画像。

export function imageRetired(state, image) {
  return Boolean(state.imageRetirements && Object.hasOwn(state.imageRetirements, image));
}

export function conditionInput(raw) {
  shape(raw, ['id', 'digest', 'class']);
  return {
    id: code(raw.id, '等价条件输入卷'),
    digest: digest(raw.digest),
    class: choose(raw.class, ['public', 'controlled'], '输入分级'),
  };
}

export function equivalenceScope(raw, state) {
  shape(raw, ['projects']);
  const projects = list(raw.projects, 1, 60, (id) => {
    const project = state.roster.projects[code(id, '等价范围项目')];
    ensure(project, 'project_missing', '等价范围包含未知项目');
    return project.id;
  }, (id) => id);
  return { projects };
}

export function equivalenceConditions(raw) {
  shape(raw, ['inputs', 'hostClasses', 'erasable', 'resultClasses']);
  const inputs = list(raw.inputs, 0, 40, conditionInput, (item) => item.id);
  const hostClasses = list(raw.hostClasses, 1, 2,
    (value) => choose(value, ['public', 'controlled'], '主机可用级别'), (value) => value);
  const resultClasses = list(raw.resultClasses, 1, 2,
    (value) => choose(value, ['summary', 'sealed'], '结果形式'), (value) => value);
  ensure(typeof raw.erasable === 'boolean', 'boolean', 'erasable 须为布尔值');
  return { inputs, hostClasses, erasable: raw.erasable, resultClasses };
}

export function decodeEquivalence(raw, state) {
  shape(raw, ['kind', 'oldImage', 'newImage', 'scope', 'conditions', 'until', 'note']);
  const oldImage = digest(raw.oldImage);
  const newImage = digest(raw.newImage);
  ensure(oldImage !== newImage, 'equivalence_pair', '旧、新镜像摘要必须不同');
  const scope = equivalenceScope(raw.scope, state);
  const conditions = equivalenceConditions(raw.conditions);
  const until = time(raw.until);
  const note = text(raw.note, '等价批准说明', 300);
  return { oldImage, newImage, scope, conditions, until, note };
}

// 返回未被等价批准覆盖的条件项；空数组表示该方案与主机的全部工作区条件都已核到等价依据。
export function uncoveredConditions(eq, manifest, host) {
  const missing = [];
  if (!eq.scope.projects.includes(manifest.project)) missing.push('project:' + manifest.project);
  for (const input of manifest.inputs) {
    const covered = eq.conditions.inputs.some((candidate) =>
      candidate.id === input.id && candidate.digest === input.digest && candidate.class === input.class);
    if (!covered) missing.push('input:' + input.id);
  }
  if (!eq.conditions.hostClasses.includes(host.classification)) missing.push('host_class');
  if (eq.conditions.erasable && !host.erasable) missing.push('erasable');
  if (!eq.conditions.resultClasses.includes(manifest.resultClass)) missing.push('result_class');
  return missing;
}
