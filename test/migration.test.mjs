import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifact, at, resources, source } from '../examples/data.mjs';
import { hash } from '../policy/values.mjs';
import { consistency } from '../report/invariants.mjs';
import { setup } from './setup.mjs';

const OLD = 'a'.repeat(64);
const NEW = 'd'.repeat(64);
const VAULT = 'e'.repeat(64);
const NEW_ART = { id: 'summary', digest: '2'.repeat(64), bytes: 176 };

function withNewImage(people) {
  for (const host of people.hosts) host.images = [OLD, NEW];
}

function equivalence(overrides = {}) {
  return {
    kind: 'image-equivalence', oldImage: OLD, newImage: NEW,
    scope: { projects: ['studio'] },
    conditions: {
      inputs: [{ id: 'local', digest: source, class: 'public' }],
      hostClasses: ['controlled'], erasable: true, resultClasses: ['summary'],
    },
    until: at(200), note: '合成等价批准：公开输入与受控擦除主机条件', ...overrides,
  };
}

function controlledOptions() {
  return {
    title: '受控输入上的镜像对照',
    inputs: [{ id: 'vault', digest: VAULT, class: 'controlled', readOnly: true }],
    resultClass: 'sealed', outputs: ['sealed'],
  };
}

test('independent equivalence covers only stated conditions and reissue mints a new pinned credential', (t) => {
  const f = setup(':memory:', withNewImage);
  t.after(() => f.ledger.close());
  f.plan('pub', 1, {}, 200);
  f.plan('ctl', 3, controlledOptions(), 200);
  const waitPub = f.book('wait-pub', 9, 'pub', 'large', 30);
  f.book('wait-ctl', 9, 'ctl', 'large', 50);

  assert.throws(() => f.run('eq-by-operator', 'desk', 11, equivalence()), { code: 'scope' });
  const eqRecord = f.submit('eq-pub', 'review-next', 11, equivalence());
  const eq = eqRecord.result;
  assert.equal(eq.status, 'approved');
  assert.equal(eq.newImage, NEW);
  const retry = f.submit('eq-pub', 'review-next', 11, equivalence());
  assert.equal(retry.duplicate, true);
  assert.equal(retry.position, eqRecord.position);
  assert.equal(retry.result.id, 'eq-pub');

  const moved = f.run('new-pub', 'desk', 12, {
    kind: 'reissue-image', run: 'wait-pub', equivalence: 'eq-pub', start: at(30),
  });
  assert.equal(moved.status, 'reissued');
  assert.equal(moved.id, 'new-pub');
  assert.equal(moved.from, 'wait-pub');
  assert.equal(moved.inheritedPlan, 'pub');
  assert.equal(moved.image, NEW);
  assert.equal(moved.profile.image, NEW);
  assert.equal(hash(moved.profile), moved.proof);
  assert.deepEqual(moved.profile.inputs, [{ id: 'local', digest: source, readOnly: true }]);
  assert.deepEqual(moved.profile.resources, resources);
  assert.equal(moved.profile.host, 'large');

  const oldView = f.read('run', { run: 'wait-pub' }, 12);
  assert.equal(oldView.status, 'superseded');
  assert.equal(oldView.superseded.to, 'new-pub');
  assert.throws(() => f.run('reissue-again', 'desk', 12,
    { kind: 'reissue-image', run: 'wait-pub', equivalence: 'eq-pub', start: at(31) }),
  { code: 'credential_unavailable' });

  assert.throws(() => f.run('reissue-ctl', 'desk', 12,
    { kind: 'reissue-image', run: 'wait-ctl', equivalence: 'eq-pub', start: at(50) }),
  (error) => {
    assert.equal(error.code, 'equivalence_missing');
    assert.match(error.message, /input:vault/);
    assert.match(error.message, /result_class/);
    return true;
  });
  assert.throws(() => f.run('reissue-missing-eq', 'desk', 12,
    { kind: 'reissue-image', run: 'wait-ctl', equivalence: 'nope', start: at(50) }),
  { code: 'equivalence_missing' });

  // 原凭据不能再启用；新凭据凭新画像证明启用。
  assert.throws(() => f.start(waitPub, 30), { code: 'start_unavailable' });
  assert.equal(f.start(moved, 30).status, 'running');
  assert.throws(() => f.read('migration', {}, 40, 'desk'), { code: 'audit_scope' });
  const migration = f.read('migration', {}, 40);
  assert.equal(migration.equivalences.length, 1);
  assert.deepEqual(migration.credentials.map((row) => row.id).sort(), ['new-pub', 'wait-pub']);
  assert.equal(f.ledger.audit('auditor').status, 'verified');
  const audit = f.ledger.audit('auditor');
  assert.equal(consistency(f.ledger.read(), 'auditor', { head: audit.head }).status, 'consistent');
});

test('retirement refuses new old-image tasks and stale activation but lets started old runs finish on their profile', (t) => {
  const f = setup(':memory:', withNewImage);
  t.after(() => f.ledger.close());
  f.plan('pub', 1, {}, 200);
  const live = f.book('old-live', 5, 'pub', 'small', 6);
  f.start(live, 6);
  const waiting = f.book('old-wait', 9, 'pub', 'large', 30);
  f.watch(live, 1, 7, 10);

  const retired = f.run('retire-old', 'keeper', 13, {
    kind: 'retire-image', image: OLD, replacement: NEW, reason: '维护员淘汰旧镜像',
  });
  assert.equal(retired.status, 'retired');
  assert.deepEqual(retired.affected.started, ['old-live']);
  assert.deepEqual(retired.affected.waiting, ['old-wait']);
  assert.throws(() => f.run('retire-again', 'keeper-next', 14,
    { kind: 'retire-image', image: OLD, replacement: NEW, reason: '重复淘汰' }),
  { code: 'retirement_exists' });
  assert.throws(() => f.book('book-old-after', 14, 'pub', 'large', 40), { code: 'image_retired' });

  // 已启动的旧工作区不受淘汰影响，按原画像完成退出、清理、结算。
  f.exit(live, 2, 18, 18, [artifact]);
  const cleaned = f.clear(live, 19, 'keeper');
  const closed = f.close(live, 20);
  assert.equal(closed.status, 'complete');
  assert.equal(cleaned.exit, f.read('trace', { run: 'old-live' }, 20).verifiedExit);
  const reservation = f.read('trace', { run: 'old-live' }, 20)
    .timeline.find((event) => event.kind === 'reservation');
  assert.equal(reservation.image, OLD);
  assert.equal(f.read('run', { run: 'old-live' }, 20).proof, live.proof);
  assert.equal(f.read('migration', { image: OLD }, 20).retirements[0].by, 'keeper');

  // 新镜像经全新方案与独立审批后仍可正常预约，淘汰不波及接替镜像。
  const fresh = f.plan('pub-new', 21, { image: NEW }, 200);
  assert.equal(f.read('plan', { plan: 'pub-new' }, 22).status, 'approve');
  const next = f.book('new-image-run', 23, 'pub-new', 'large', 25);
  assert.equal(next.profile.image, NEW);
  assert.equal(f.start(next, 25).status, 'running');
  // 淘汰前留下的旧凭据到窗口也不能再以旧镜像启用，只能走新审批或等价改发。
  assert.throws(() => f.start(waiting, 30), { code: 'image_retired' });
  assert.equal(f.ledger.audit('auditor').status, 'verified');
});

test('per-run safety stop keeps the specific scope and preserves exit evidence through settlement', (t) => {
  const f = setup(':memory:', withNewImage);
  t.after(() => f.ledger.close());
  f.plan('ctl', 1, controlledOptions(), 200);
  const risk = f.book('old-risk', 5, 'ctl', 'large', 8);
  f.start(risk, 8);
  f.watch(risk, 1, 9, 10);

  assert.throws(() => f.run('stop-by-operator', 'desk', 14,
    { kind: 'stop-run', run: 'old-risk', note: '越权停止' }), { code: 'scope' });
  const stopped = f.run('stop-risk', 'review', 14,
    { kind: 'stop-run', run: 'old-risk', note: '旧镜像该用途不再安全，按本运行停止' });
  assert.equal(stopped.status, 'stop_requested');
  assert.equal(stopped.scope, 'run');
  assert.throws(() => f.run('stop-twice', 'review-next', 15,
    { kind: 'stop-run', run: 'old-risk', note: '再次停止' }), { code: 'stop_unavailable' });

  const exit = f.exit(risk, 2, 15, 15, []);
  assert.deepEqual(exit.added[0].reasons, []);
  const cleaned = f.clear(risk, 16, 'keeper-next');
  const closed = f.close(risk, 17);
  assert.equal(closed.status, 'stopped');
  assert.deepEqual(closed.artifacts, []);
  const trace = f.read('trace', { run: 'old-risk' }, 17);
  const stopEvent = trace.timeline.find((event) => event.kind === 'stop_requested');
  assert.equal(stopEvent.scope, 'run');
  assert.equal(stopEvent.actor, 'review');
  assert.equal(stopEvent.reason, '旧镜像该用途不再安全，按本运行停止');
  assert.equal(trace.verifiedExit, cleaned.exit);
  assert.equal(f.read('run', { run: 'old-risk' }, 17).closed.exit, cleaned.exit);
  assert.equal(f.read('cleanup-queue', { project: 'studio' }, 17).items.length, 0);
});

test('the reissued new-image group settles from its own observations and cannot borrow either old group evidence', (t) => {
  const f = setup(':memory:', withNewImage);
  t.after(() => f.ledger.close());
  f.plan('pub', 1, {}, 200);
  f.plan('ctl', 3, controlledOptions(), 200);
  const oldPub = f.book('old-pub', 5, 'pub', 'small', 6);
  const oldCtl = f.book('old-ctl', 5, 'ctl', 'large', 8);
  f.start(oldPub, 6);
  f.start(oldCtl, 8);
  const waitPub = f.book('wait-pub', 9, 'pub', 'large', 30);
  f.watch(oldPub, 1, 7, 10);
  f.watch(oldCtl, 1, 9, 10);

  f.run('eq-pub', 'review-next', 11, equivalence());
  const newRun = f.run('new-pub', 'desk', 12,
    { kind: 'reissue-image', run: 'wait-pub', equivalence: 'eq-pub', start: at(30) });
  f.run('retire-old', 'keeper', 13,
    { kind: 'retire-image', image: OLD, replacement: NEW, reason: '限定迁移淘汰旧镜像' });
  f.run('stop-ctl', 'review', 14,
    { kind: 'stop-run', run: 'old-ctl', note: '受控用途在旧镜像上不再安全' });

  f.exit(oldCtl, 2, 15, 15, []);
  f.watch(oldPub, 2, 12, 15);
  const oldCtlClean = f.clear(oldCtl, 16, 'keeper-next');
  const oldCtlClose = f.close(oldCtl, 17);
  assert.equal(oldCtlClose.status, 'stopped');

  f.exit(oldPub, 3, 18, 18, [artifact]);
  const oldPubClean = f.clear(oldPub, 19, 'keeper');
  const oldPubClose = f.close(oldPub, 20);
  assert.equal(oldPubClose.status, 'complete');
  assert.deepEqual(oldPubClose.artifacts, [artifact]);

  f.start(newRun, 30);
  f.watch(newRun, 1, 32, 32);
  f.watch(newRun, 2, 34, 34);
  const newExit = f.exit(newRun, 3, 36, 36, [NEW_ART]);
  assert.deepEqual(newExit.added.map((row) => row.sequence), [3]);
  assert.deepEqual(newExit.added[0].reasons, []);

  // 任一组旧工作区的退出证据都不能为新凭据办理清理结算。
  for (const [request, evidence] of [['cross-pub', oldPubClean.exit], ['cross-ctl', oldCtlClean.exit]]) {
    assert.throws(() => f.run(request, 'keeper', 37, {
      kind: 'cleanup', run: newRun.id, evidence, observed: at(37), wipe: 'complete', note: '套用旧退出证据',
    }), { code: 'cleanup_exit' });
  }
  const newClean = f.clear(newRun, 37, 'keeper-next');
  assert.equal(newClean.exit, f.read('trace', { run: newRun.id }, 37).verifiedExit);
  const newClose = f.close(newRun, 38);
  assert.equal(newClose.status, 'complete');
  assert.deepEqual(newClose.artifacts, [NEW_ART]);
  assert.notEqual(newClean.exit, oldPubClean.exit);
  assert.notEqual(newClean.exit, oldCtlClean.exit);

  // 旧组的产物摘要也不能用于新组的结果复核。
  assert.throws(() => f.run('borrow-manifest', 'review', 39, {
    kind: 'review-result', run: newRun.id, manifest: hash([artifact]),
    decision: 'allow', until: at(60), reason: '套用旧组产物清单',
  }), { code: 'result_manifest' });
  f.run('publish-new', 'review', 39, {
    kind: 'review-result', run: newRun.id, manifest: hash(newClose.artifacts),
    decision: 'allow', until: at(60), reason: '新镜像本组观察结算',
  });
  const result = f.read('result', { run: newRun.id }, 40, 'designer');
  assert.equal(result.status, 'available');
  assert.deepEqual(result.items, [NEW_ART]);
  const oldResult = f.read('result', { run: oldPub.id }, 40, 'designer');
  assert.equal(oldResult.status, 'awaiting_review');

  const obs = f.read('observations', { run: newRun.id }, 40);
  assert.equal(obs.applied, 3);
  assert.deepEqual(obs.items.map((item) => item.sequence), [1, 2, 3]);
  const migration = f.read('migration', {}, 40);
  assert.equal(migration.equivalences[0].id, 'eq-pub');
  assert.equal(migration.retirements[0].image, OLD);
  const byId = Object.fromEntries(migration.credentials.map((row) => [row.id, row]));
  assert.equal(byId['wait-pub'].superseded.to, 'new-pub');
  assert.equal(byId['new-pub'].migration.equivalence, 'eq-pub');
  assert.equal(f.ledger.audit('auditor').status, 'verified');
  const audit = f.ledger.audit('auditor');
  assert.equal(consistency(f.ledger.read(), 'auditor', { head: audit.head }).status, 'consistent');
});

test('CLI submit and query carry the migration operations end to end', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'q008-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const db = join(folder, 'cli-migration.sqlite');
  const f = setup(db, withNewImage);
  f.plan('pub', 1, {}, 200);
  f.ledger.close();
  const command = fileURLToPath(new URL('../cli/workspace.mjs', import.meta.url));
  function cli(args, data) {
    const result = spawnSync(process.execPath, [command, db, ...args], {
      encoding: 'utf8', input: data === undefined ? undefined : JSON.stringify(data),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const eq = cli(['submit', 'review-next', at(20), 'eq-cli', '-'], equivalence());
  assert.equal(eq.result.status, 'approved');
  const retired = cli(['submit', 'keeper', at(21), 'retire-cli', '-'], {
    kind: 'retire-image', image: OLD, replacement: NEW, reason: 'CLI 冒烟：淘汰旧镜像',
  });
  assert.equal(retired.result.status, 'retired');
  const migration = cli(['query', 'auditor', at(22), '-'], { view: 'migration', input: {} });
  assert.equal(migration.equivalences[0].id, 'eq-cli');
  assert.equal(migration.retirements[0].image, OLD);
  const state = cli(['verify-state', 'auditor']);
  assert.equal(state.status, 'consistent');
  const audit = cli(['audit', 'auditor']);
  assert.equal(audit.status, 'verified');
});
