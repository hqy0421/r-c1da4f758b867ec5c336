import { entriesFor } from '../airlog/receipts.ts';
import type { Entry } from '../airlog/receipts.ts';
import { laneFor } from '../rundown/compile.ts';
import type { Segment, Version } from '../rundown/compile.ts';
import type { Window } from '../schedule/model.ts';

export function union(windows: Window[]): Window[] {
  const ordered = windows.toSorted((a, b) => a.start - b.start || a.end - b.end);
  const merged: Window[] = [];
  for (const part of ordered) {
    const last = merged.at(-1);
    if (last && part.start <= last.end) last.end = Math.max(last.end, part.end);
    else merged.push({ start: part.start, end: part.end });
  }
  return merged;
}

export type CoverageStatus = 'missing' | 'partial' | 'covered';

export type CoveragePlan = {
  /** 全部输入区间求并集后的原始实播区间（不裁剪到计划）。 */
  union: Window[];
  /** 与计划切片相交的净覆盖区间（左闭右开）。 */
  covered: Window[];
  missing: Window[];
  outside: Window[];
  status: CoverageStatus;
  /** 计划内净覆盖毫秒数（并集口径，重叠不重复计时）。 */
  coveredMs: number;
  plannedMs: number;
};

/** 对一组实播窗口做并集，并对照单个计划切片计算覆盖、缺口与超出。 */
export function reconcileWindows(segment: Segment, windows: Window[]): CoveragePlan {
  const actual = union(windows);
  const covered = actual.map(window => ({
    start: Math.max(window.start, segment.start),
    end: Math.min(window.end, segment.end)
  })).filter(window => window.start < window.end);
  const missing: Window[] = [];
  let cursor = segment.start;
  for (const part of covered) {
    if (cursor < part.start) missing.push({ start: cursor, end: part.start });
    cursor = part.end;
  }
  if (cursor < segment.end) missing.push({ start: cursor, end: segment.end });
  const outside = actual.flatMap(window => [
    { start: window.start, end: Math.min(window.end, segment.start) },
    { start: Math.max(window.start, segment.end), end: window.end }
  ].filter(part => part.start < part.end));
  const status: CoverageStatus = covered.length === 0 ? 'missing' : missing.length ? 'partial' : 'covered';
  return {
    union: actual,
    covered, missing, outside, status,
    coveredMs: covered.reduce((total, window) => total + window.end - window.start, 0),
    plannedMs: segment.end - segment.start
  };
}

export type SourceEvidence = CoveragePlan & {
  source: string;
  receipts: Entry[];
};

export type RoundView = CoveragePlan & {
  /** 轮次标签；未标注轮次的凭证归为 null（默认轮）。 */
  round: string | null;
  label: string;
  receipts: Entry[];
  /** 该轮内每个观察点（发出设备）各自的证据与区间，按入账顺序排列。 */
  sources: SourceEvidence[];
};

export type SegmentRow = {
  segment: Segment;
  /** 该切片在截点前的全部凭证（跨轮、跨来源）。 */
  receipts: Entry[];
  /** 按轮次分开的核对结果，顺序为各轮首条凭证的入账顺序。 */
  rounds: RoundView[];
  /**
   * 头条对账口径：该切片最早一轮的净覆盖结果。
   * 多轮并存时第二轮及以后不得回填第一轮缺口；无凭证时为整段缺播。
   * 旧数据全部属于默认轮，这些字段与历史 compare 输出一致。
   */
  covered: Window[];
  missing: Window[];
  outside: Window[];
  status: CoverageStatus;
  coveredMs: number;
};

const DEFAULT_ROUND_LABEL = '默认轮次';

function buildRound(segment: Segment, round: string, receipts: Entry[]): RoundView {
  const plan = reconcileWindows(segment, receipts);
  const bySource = new Map<string, Entry[]>();
  for (const entry of receipts) {
    const list = bySource.get(entry.source) ?? [];
    list.push(entry);
    bySource.set(entry.source, list);
  }
  const sources: SourceEvidence[] = [...bySource.entries()].map(([source, sourceReceipts]) => ({
    source,
    receipts: sourceReceipts,
    ...reconcileWindows(segment, sourceReceipts)
  }));
  return {
    round: round === '' ? null : round,
    label: round === '' ? DEFAULT_ROUND_LABEL : round,
    receipts,
    sources,
    ...plan
  };
}

export function compare(version: Version, region: string, log: Entry[], through = Infinity) {
  const lane = laneFor(version, region);
  const entries = entriesFor(log, version.id, region, through);
  const rows: SegmentRow[] = lane.segments.map(segment => {
    const segmentEntries = entries.filter(entry => entry.segment === segment.id);
    const groups = new Map<string, Entry[]>();
    for (const entry of segmentEntries) {
      const key = entry.round ?? '';
      const list = groups.get(key) ?? [];
      list.push(entry);
      groups.set(key, list);
    }
    const rounds = [...groups.entries()].map(([round, roundEntries]) => buildRound(segment, round, roundEntries));
    const headline: CoveragePlan = rounds[0] ?? reconcileWindows(segment, []);
    return {
      segment,
      receipts: segmentEntries,
      rounds,
      covered: headline.covered,
      missing: headline.missing,
      outside: headline.outside,
      status: headline.status,
      coveredMs: headline.coveredMs
    };
  });
  return { rows, interrupted: lane.interrupted, unmatched: entries.filter(entry => entry.segment === null) };
}
