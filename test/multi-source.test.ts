import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { record } from '../src/airlog/receipts.ts';
import type { Entry } from '../src/airlog/receipts.ts';
import { compare } from '../src/reconcile/compare.ts';
import { publish } from '../src/rundown/compile.ts';
import { sampleDraft, station } from '../src/schedule/fixture.ts';
import { createDesk } from '../src/desk/server.ts';

const t = (hhmm: string) => Date.parse('2026-11-01T' + hhmm + ':00Z');

async function start(file?: string) {
  const server = createDesk({ file, now: () => '2026-11-01T12:00:00.000Z' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  return {
    base,
    async api(path: string, body?: object, status = 200) {
      const response = await fetch(base + '/api/' + path, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      } : undefined);
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

test('per-device credential ids dedup only within the issuing source', () => {
  const versions: ReturnType<typeof publish>[] = [];
  publish(station, sampleDraft(), versions, '2026-10-31T21:00:00.000Z');
  const entries: Entry[] = [];
  const base = { version: 'v1', region: 'harbor', segment: 'slot:local' };
  const consoleEntry = record(versions, entries, {
    ...base, id: 'R-001', source: '控制台', round: 'r1', start: t('13:20'), end: t('13:34')
  });
  // 监听器设备使用同一编号空间：跨来源同号是另一份凭证。
  const listenerEntry = record(versions, entries, {
    ...base, id: 'R-001', source: '监听器', round: 'r1', start: t('13:37'), end: t('13:46')
  });
  assert.equal(consoleEntry.sequence, 1);
  assert.equal(listenerEntry.sequence, 2);
  assert.equal(entries.length, 2);
  // 同设备同号同内容重报返回原序号，不增加账面条目。
  const reReport = record(versions, entries, {
    ...base, id: 'R-001', source: '控制台', round: 'r1', start: t('13:20'), end: t('13:34')
  });
  assert.equal(reReport.sequence, 1);
  assert.equal(entries.length, 2);
  // 同设备同号但内容冲突必须报错。
  assert.throws(() => record(versions, entries, {
    ...base, id: 'R-001', source: '控制台', round: 'r1', start: t('13:20'), end: t('13:35')
  }), /不同实播记录/);
  // 同设备编号不能挪到另一轮。
  assert.throws(() => record(versions, entries, {
    ...base, id: 'R-001', source: '控制台', round: 'r2', start: t('14:10'), end: t('14:28')
  }), /不同实播记录/);
});

test('console and listener merge net coverage within a round while sources stay separate', async ctx => {
  const { base, api, close } = await start();
  ctx.after(close);
  const page = await (await fetch(base)).text();
  assert.match(page, /name="round"/);
  const script = await (await fetch(base + '/desk.js')).text();
  assert.match(script, /source-evidence/);
  assert.match(script, /\/api\/replay/);

  const desk = await api('desk');
  const local = desk.lanes.find((lane: { region: string }) => lane.region === 'harbor')
    .segments.find((segment: { id: string }) => segment.id === 'slot:local');
  assert.equal(local.start, t('13:20'));
  assert.equal(local.end, t('13:55'));

  const baseReceipt = { version: 'v1', region: 'harbor', segment: 'slot:local' };
  // 第一轮实播：控制台记录前半段，监听器记录后半段，13:37–13:41 重叠四分钟。
  await api('receipt', { ...baseReceipt, id: 'R-001', source: '控制台', round: 'r1', start: t('13:20'), end: t('13:34') });
  await api('receipt', { ...baseReceipt, id: 'R-002', source: '控制台', round: 'r1', start: t('13:34'), end: t('13:41') });
  await api('receipt', { ...baseReceipt, id: 'R-001', source: '监听器', round: 'r1', start: t('13:37'), end: t('13:46') });
  await api('receipt', { ...baseReceipt, id: 'R-002', source: '监听器', round: 'r1', start: t('13:46'), end: t('13:50') });
  // 同设备重报：幂等。
  const duplicate = await api('receipt', { ...baseReceipt, id: 'R-001', source: '控制台', round: 'r1', start: t('13:20'), end: t('13:34') });
  assert.equal(duplicate.sequence, 1);
  // 冲突重报与跨轮挪用编号均被拒绝。
  await api('receipt', { ...baseReceipt, id: 'R-001', source: '控制台', round: 'r1', start: t('13:20'), end: t('13:35') }, 400);
  await api('receipt', { ...baseReceipt, id: 'R-001', source: '控制台', round: 'r2', start: t('14:10'), end: t('14:28') }, 400);
  // 第二轮实际播出：同一节目切片的另一次播出，落在计划窗口之外。
  await api('receipt', { ...baseReceipt, id: 'R-101', source: '监听器', round: 'r2', start: t('14:10'), end: t('14:28') });
  await api('receipt', { ...baseReceipt, id: 'R-102', source: '监听器', round: 'r2', start: t('14:28'), end: t('14:45') });

  const replay = await api('replay?version=v1&region=harbor');
  const row = replay.rows.find((item: { segment: { id: string } }) => item.segment.id === 'slot:local');
  assert.equal(row.receipts.length, 6);
  assert.equal(row.rounds.length, 2);
  const [first, second] = row.rounds;

  // 第一轮：跨来源并集得到净覆盖 13:20–13:50，尾部 5 分钟缺口保留。
  assert.equal(first.round, 'r1');
  assert.deepEqual(first.covered, [{ start: t('13:20'), end: t('13:50') }]);
  assert.deepEqual(first.missing, [{ start: t('13:50'), end: t('13:55') }]);
  assert.deepEqual(first.outside, []);
  assert.equal(first.status, 'partial');
  assert.equal(first.coveredMs, 30 * 60000);
  assert.equal(first.coveredMs, first.covered[0].end - first.covered[0].start);

  // 证据来源分别展示：各自的原始并集与凭证序号。
  assert.equal(first.sources.length, 2);
  const consoleSource = first.sources.find((s: { source: string }) => s.source === '控制台');
  const listenerSource = first.sources.find((s: { source: string }) => s.source === '监听器');
  assert.deepEqual(consoleSource.union, [{ start: t('13:20'), end: t('13:41') }]);
  assert.deepEqual(listenerSource.union, [{ start: t('13:37'), end: t('13:50') }]);
  assert.deepEqual(consoleSource.receipts.map((e: Entry) => [e.sequence, e.id]), [[1, 'R-001'], [2, 'R-002']]);
  assert.deepEqual(listenerSource.receipts.map((e: Entry) => [e.sequence, e.id]), [[3, 'R-001'], [4, 'R-002']]);

  // 头条口径锁定最早一轮：第二轮的完整播出不得回填第一轮缺口。
  assert.deepEqual(row.missing, [{ start: t('13:50'), end: t('13:55') }]);
  assert.equal(row.status, 'partial');

  // 第二轮独立核对：对原计划而言整段在窗外，记为超出与缺播，不并入第一轮。
  assert.equal(second.round, 'r2');
  assert.deepEqual(second.covered, []);
  assert.deepEqual(second.missing, [{ start: t('13:20'), end: t('13:55') }]);
  // 整轮都在计划窗口之后：超出区间保留第二轮的真实时间戳。
  assert.deepEqual(second.outside, [{ start: t('14:10'), end: t('14:45') }]);
  assert.equal(second.status, 'missing');

  // 回放序号截点与轮次分组协同：through=3 时第二轮尚未入账。
  const cut = await api('replay?version=v1&region=harbor&through=3');
  const cutRow = cut.rows.find((item: { segment: { id: string } }) => item.segment.id === 'slot:local');
  assert.equal(cutRow.rounds.length, 1);
  assert.deepEqual(cutRow.rounds[0].covered, [{ start: t('13:20'), end: t('13:46') }]);
  assert.deepEqual(cutRow.rounds[0].missing, [{ start: t('13:46'), end: t('13:55') }]);
});

test('untagged legacy receipts keep the historical single-round shape in compare', () => {
  const versions: ReturnType<typeof publish>[] = [];
  publish(station, sampleDraft(), versions, '2026-10-31T21:00:00.000Z');
  const entries: Entry[] = [];
  record(versions, entries, {
    version: 'v1', region: 'harbor', segment: 'slot:local',
    id: 'p1', source: '测试记录器', start: t('13:30'), end: t('13:41')
  });
  record(versions, entries, {
    version: 'v1', region: 'harbor', segment: 'slot:local',
    id: 'p2', source: '测试记录器', start: t('13:38'), end: t('13:50')
  });
  const result = compare(versions[0], 'harbor', entries);
  const row = result.rows.find(item => item.segment.id === 'slot:local');
  assert.equal(row.rounds.length, 1);
  assert.equal(row.rounds[0].round, null);
  assert.equal(row.rounds[0].label, '默认轮次');
  // 与历史 compare 完全相同的并集/裁剪口径。
  assert.deepEqual(row.covered, [{ start: t('13:30'), end: t('13:50') }]);
  assert.deepEqual(row.missing, [
    { start: t('13:20'), end: t('13:30') },
    { start: t('13:50'), end: t('13:55') }
  ]);
  assert.deepEqual(row.outside, []);
  assert.equal(row.status, 'partial');
});

test('round-tagged evidence and alias fields survive restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aircue-multi-'));
  const state = join(directory, 'state.json');
  let first: ReturnType<typeof start> | undefined;
  let second: ReturnType<typeof start> | undefined;
  try {
    first = await start(state);
    // 使用 device / roundId 别名提交，等价于 source / round。
    await first.api('receipt', {
      version: 'v1', region: 'harbor', segment: 'slot:local',
      id: 'A-1', device: '控制台', roundId: 'round-a', start: t('13:20'), end: t('13:40')
    });
    await first.api('receipt', {
      version: 'v1', region: 'harbor', segment: 'slot:local',
      id: 'A-1', source: '监听器', round: 'round-a', start: t('13:35'), end: t('13:55')
    });
    const expected = await first.api('replay?version=v1&region=harbor');
    const row = expected.rows.find((item: { segment: { id: string } }) => item.segment.id === 'slot:local');
    assert.equal(row.rounds.length, 1);
    assert.equal(row.rounds[0].round, 'round-a');
    assert.deepEqual(row.rounds[0].covered, [{ start: t('13:20'), end: t('13:55') }]);
    await first.close();
    first = undefined;

    second = await start(state);
    const replayed = await second.api('replay?version=v1&region=harbor');
    assert.deepEqual(replayed, expected);
  } finally {
    await first?.close().catch(() => undefined);
    await second?.close().catch(() => undefined);
    rmSync(directory, { recursive: true, force: true });
  }
});
