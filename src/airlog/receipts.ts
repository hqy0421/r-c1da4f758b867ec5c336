import { laneFor, versionFor } from '../rundown/compile.ts';
import type { Version } from '../rundown/compile.ts';
import { requireFact } from '../schedule/model.ts';
import type { Window } from '../schedule/model.ts';

export type Receipt = Window & {
  id: string; version: string; region: string; segment: string | null;
  source: string;
  /** 同一轮实际播出的分组标识；缺省表示未分轮的默认轮。 */
  round?: string;
  /** round 的可选别名。 */
  roundId?: string;
};
export type Entry = Receipt & { sequence: number };

/** 轮次标签只做去空白与长度校验；空串视为未标注。 */
export function normalizeRound(round: unknown): string | undefined {
  if (round === undefined || round === null) return undefined;
  requireFact(typeof round === 'string', '播出轮次须为文本');
  const trimmed = round.trim();
  if (!trimmed) return undefined;
  requireFact(trimmed.length <= 64, '播出轮次最长 64 个字符');
  return trimmed;
}

/**
 * 凭证编号只在发出它的来源设备内去重：
 * 身份是「来源设备 + 凭证编号」，不同观察点同号是两份独立凭证。
 */
export function credentialKey(receipt: Pick<Receipt, 'source' | 'id'>): string {
  return receipt.source + '\u0000' + receipt.id;
}

export function sameCredential(
  left: Pick<Receipt, 'source' | 'id'>,
  right: Pick<Receipt, 'source' | 'id'>
): boolean {
  return credentialKey(left) === credentialKey(right);
}

export function record(versions: Version[], entries: Entry[], receipt: Receipt) {
  requireFact(typeof receipt.id === 'string' && receipt.id.trim().length > 0, '缺少凭证编号');
  requireFact(typeof receipt.source === 'string' && receipt.source.trim().length > 0, '缺少凭证来源');
  requireFact(Number.isSafeInteger(receipt.start) && Number.isSafeInteger(receipt.end) &&
    receipt.start >= 0 && receipt.end <= 8640000000000000 && receipt.start < receipt.end, '实播时间须为有效区间');
  const round = normalizeRound(receipt.round ?? receipt.roundId);
  const lane = laneFor(versionFor(versions, receipt.version), receipt.region);
  requireFact(receipt.segment === null || lane.segments.some(s => s.id === receipt.segment), '该区域版本中找不到凭证对应切片');
  const incoming: Receipt = { ...receipt, round };
  // 去重范围仅限同一发出设备：跨来源的相同编号互不影响。
  const prior = entries.find(entry => sameCredential(entry, incoming));
  if (prior) {
    requireFact(prior.version === incoming.version && prior.region === incoming.region &&
      prior.segment === incoming.segment && prior.start === incoming.start &&
      prior.end === incoming.end && prior.source === incoming.source &&
      prior.round === incoming.round, '同一设备的凭证编号已用于不同实播记录');
    return prior;
  }
  const entry = { ...incoming, sequence: (entries.at(-1)?.sequence ?? 0) + 1 };
  entries.push(entry);
  return entry;
}

export function entriesFor(entries: Entry[], version: string, region: string, through = Infinity) {
  return entries.filter(e => e.version === version && e.region === region && e.sequence <= through);
}
