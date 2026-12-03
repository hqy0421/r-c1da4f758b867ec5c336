const element = id => document.getElementById(id);
const region = element('region');
const version = element('version');
const through = element('through');
const slot = element('slot');
let desk;
let busy = false;

function node(tag, value, className) {
  const result = document.createElement(tag);
  if (value !== undefined) result.textContent = value;
  if (className) result.className = className;
  return result;
}

function options(select, choices, preferred = select.value) {
  select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
  if (choices.some(([value]) => value === preferred)) select.value = preferred;
}

function notice(id, value) {
  const label = element(id);
  label.textContent = value;
  label.hidden = !value;
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function selectedRegion() {
  return desk.station.regions.find(candidate => candidate.id === region.value);
}

function time(epoch) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: selectedRegion().zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset'
  }).format(epoch);
}

function windowLabel(item) {
  return time(item.start) + ' 至 ' + time(item.end);
}

function list(values) {
  const ul = node('ul');
  ul.append(...values.map(value => node('li', value)));
  return values.length ? ul : '—';
}

function table(headers, rows) {
  const wrap = node('div', undefined, 'table-scroll');
  const table = node('table');
  const header = table.createTHead().insertRow();
  for (const label of headers) {
    const cell = node('th', label);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = table.createTBody();
  for (const cells of rows) {
    const tr = body.insertRow();
    for (const value of cells) tr.insertCell().append(value);
  }
  wrap.append(table);
  return wrap;
}

function renderDraft() {
  const lane = desk.lanes.find(candidate => candidate.region === region.value);
  const conflicts = element('conflicts');
  conflicts.replaceChildren();
  if (desk.conflicts.length) conflicts.append(list(desk.conflicts.map(({ region, left, right }) =>
    desk.station.regions.find(item => item.id === region).label + '：' + left + ' 与 ' + right + ' 重叠')));
  element('publish').disabled = desk.conflicts.length !== 0 || busy;
  const timeline = element('timeline');
  timeline.replaceChildren();
  if (lane.segments.length) {
    const track = node('div', undefined, 'track');
    const start = lane.segments[0].start;
    const span = Math.max(...lane.segments.map(segment => segment.end)) - start;
    for (const segment of lane.segments) {
      const part = node('div', segment.title, 'segment ' + segment.kind);
      part.title = segment.title + ' · ' + windowLabel(segment);
      part.style.left = (100 * (segment.start - start) / span) + '%';
      part.style.width = (100 * (segment.end - segment.start) / span) + '%';
      track.append(part);
    }
    timeline.append(track);
  }
  const kinds = { show: '节目', announcement: '公告', makeup: '补播' };
  element('draft-table').replaceChildren(table(['节目', '类型', '区域本地时段'], lane.segments.map(segment =>
    [segment.title, kinds[segment.kind], windowLabel(segment)])));
}

function durationLabel(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return minutes + ' 分钟';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours + ' 小时' + (rest ? rest + ' 分钟' : '');
}

const statusNames = { covered: '完整', partial: '部分', missing: '缺播' };
function statusBadge(status) {
  return node('span', statusNames[status] ?? status, 'status-badge ' + status);
}

function windowList(windows) {
  return list(windows.map(windowLabel));
}

/** 一个轮次内按观察点（发出设备）分别列示凭证与该来源区间。 */
function sourceEvidenceCell(round) {
  const wrap = node('div', undefined, 'source-evidence');
  for (const source of round.sources) {
    const block = node('div', undefined, 'source-block');
    const head = node('div', undefined, 'source-head');
    head.append(node('span', source.source, 'source-name'));
    head.append(node('span', source.receipts.length + ' 条凭证 · 计划内净覆盖 ' + durationLabel(source.coveredMs), 'source-meta'));
    block.append(head);
    block.append(list(source.receipts.map(entry =>
      '#' + entry.sequence + ' ' + entry.id + ' · ' + windowLabel(entry))));
    block.append(node('div', '该设备实播区间：' + source.union.map(windowLabel).join('、'), 'source-ranges'));
    wrap.append(block);
  }
  return wrap;
}

function roundTable(row) {
  const wrap = node('div', undefined, 'table-scroll');
  const tableEl = node('table');
  const header = tableEl.createTHead().insertRow();
  for (const label of ['播出轮次', '跨来源合并净覆盖', '缺口', '超出计划', '状态', '证据来源（按设备分别列示）']) {
    const cell = node('th', label);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = tableEl.createTBody();
  if (!row.rounds.length) {
    const tr = body.insertRow();
    const cell = tr.insertCell();
    cell.colSpan = 6;
    cell.textContent = '该切片在当前凭证截点前没有任何实播凭证。';
  }
  for (const round of row.rounds) {
    const tr = body.insertRow();
    const roundCell = tr.insertCell();
    roundCell.append(node('div', round.label, 'round-name'));
    roundCell.append(node('div', round.receipts.length + ' 条凭证 · 净覆盖 ' +
      durationLabel(round.coveredMs) + ' / 计划 ' + durationLabel(round.plannedMs), 'round-meta'));
    const coveredCell = tr.insertCell();
    coveredCell.append(windowList(round.covered));
    const missingCell = tr.insertCell();
    missingCell.append(windowList(round.missing));
    const outsideCell = tr.insertCell();
    outsideCell.append(windowList(round.outside));
    const statusCell = tr.insertCell();
    statusCell.append(statusBadge(round.status));
    tr.insertCell().append(sourceEvidenceCell(round));
  }
  wrap.append(tableEl);
  return wrap;
}

function renderComparison(playback) {
  const container = element('comparison');
  container.replaceChildren();
  for (const row of playback.rows) {
    const card = node('section', undefined, 'recon-card');
    const head = node('div', undefined, 'recon-head');
    head.append(node('h3', row.segment.title));
    head.append(node('span', windowLabel(row.segment), 'recon-plan'));
    const headline = node('span', undefined, 'recon-headline');
    headline.append(statusBadge(row.status));
    headline.append(node('span', '最早轮次净覆盖 ' + durationLabel(row.coveredMs) +
      ' / 计划 ' + durationLabel(row.segment.end - row.segment.start), 'recon-cover'));
    head.append(headline);
    card.append(head);
    card.append(roundTable(row));
    container.append(card);
  }
}

let replayRequest = 0;
let replayContext;
async function renderReplay() {
  const request = ++replayRequest;
  replayContext = undefined;
  const current = { version: version.value, region: region.value, through: through.value };
  const query = new URLSearchParams({ version: current.version, region: current.region });
  if (current.through !== '') query.set('through', current.through);
  const playback = await api('/api/replay?' + query);
  if (request !== replayRequest) return;
  element('replay-meta').textContent = playback.version + ' · 签发 ' + playback.issuedAt +
    ' · 截至凭证 #' + playback.through;
  renderComparison(playback);
  const interrupted = element('interruptions');
  interrupted.replaceChildren();
  if (playback.interrupted.length) interrupted.append(node('p', '公告切入'), list(playback.interrupted.map(item =>
    item.title + ' · ' + windowLabel(item) + ' · 公告 ' + item.announcementId)));
  const unmatched = element('unmatched');
  unmatched.replaceChildren();
  if (playback.unmatched.length) unmatched.append(node('p', '无计划切片的凭证'), list(playback.unmatched.map(entry =>
    '#' + entry.sequence + ' ' + entry.id + ' · ' + entry.source +
    (entry.round ? ' · 轮次 ' + entry.round : '') + ' · ' + windowLabel(entry))));
  const segmentChoices = [];
  for (const row of playback.rows) {
    const choice = [row.segment.id, row.segment.title + ' · ' + windowLabel(row.segment)];
    if (!segmentChoices.some(([id]) => id === row.segment.id)) segmentChoices.push(choice);
  }
  options(element('simulate').elements.segment, segmentChoices);
  options(element('receipt').elements.segment, [['', '计划外实播']].concat(segmentChoices));
  options(element('makeup').elements.segment, playback.rows
    .filter(row => row.segment.kind === 'show' && row.missing.length)
    .map(row => [row.segment.id, row.segment.title + ' · ' + windowLabel(row.segment)]));
  replayContext = current;
}

async function refresh(selectVersion) {
  desk = await api('/api/desk');
  const regions = desk.station.regions.map(item => [item.id, item.label + ' · ' + item.zone]);
  options(region, regions);
  for (const select of document.querySelectorAll('[data-regions]')) {
    options(select, [['*', '全部区域 · 联播时间 UTC']].concat(regions));
  }
  through.placeholder = '最新 #' + desk.sequence;
  const versions = desk.versions.map(item => [item.id, item.id + ' · ' + item.issuedAt]);
  options(version, versions, selectVersion ?? (version.value || versions.at(-1)[0]));
  options(element('edit-slot'), [['', '新节目']].concat(desk.draft.slots
    .filter(item => !item.makeupOf).map(item => [item.id, item.title + ' · ' + item.id])));
  options(element('replaces'), [['', '不替换']].concat(desk.draft.slots
    .filter(item => item.region === '*').map(item => [item.id, item.title])));
  if (!slot.elements.date.value) slot.elements.date.value = desk.sampleDay;
  if (!element('makeup').elements.date.value) element('makeup').elements.date.value = desk.sampleDay;
  renderDraft();
  await renderReplay();
}

function populateSlot() {
  const selected = desk.draft.slots.find(item => item.id === element('edit-slot').value);
  const fields = selected ?? { id: '', title: '', region: '*', date: desk.sampleDay, time: '', minutes: 20 };
  for (const key of ['id', 'title', 'region', 'date', 'time', 'minutes', 'replaces']) {
    slot.elements[key].value = fields[key] ?? '';
  }
}

async function mutate(path, body, message, openNew = false) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('button, select, input')];
  controls.forEach(control => { control.disabled = true; });
  notice('error', '');
  notice('message', '');
  try {
    const result = await api(path, body);
    if (openNew || path === '/api/receipt' || path === '/api/simulate') through.value = '';
    await refresh(openNew ? result.id : undefined);
    notice('message', message);
  } catch (error) {
    notice('error', error.message);
  } finally {
    busy = false;
    controls.forEach(control => { control.disabled = false; });
    if (desk) element('publish').disabled = desk.conflicts.length !== 0;
  }
}

function bind(formId, action) {
  element(formId).addEventListener('submit', event => {
    event.preventDefault();
    try {
      action(Object.fromEntries(new FormData(event.currentTarget)));
    } catch (error) {
      showError(error);
    }
  });
}

function utc(value) {
  return Date.parse(value + 'Z');
}

function context(body) {
  if (!replayContext || replayContext.version !== version.value ||
      replayContext.region !== region.value || replayContext.through !== through.value) {
    throw new Error('请等待所选区域和签发版本的对账结果载入');
  }
  return { ...body, version: version.value, region: region.value };
}

function showError(error) {
  notice('error', error.message);
}

element('edit-slot').addEventListener('change', populateSlot);
element('publish').addEventListener('click', () => mutate('/api/publish', {}, '已签发节目单', true));
region.addEventListener('change', () => { renderDraft(); renderReplay().catch(showError); });
version.addEventListener('change', () => renderReplay().catch(showError));
through.addEventListener('change', () => renderReplay().catch(showError));
bind('slot', body => mutate('/api/slot', { ...body, minutes: Number(body.minutes) }, '节目草稿已保存'));
bind('notice', body => mutate('/api/notice', {
  ...body, start: utc(body.start), end: utc(body.end), publish: body.publish === 'on'
}, '公告已提交', body.publish === 'on'));
bind('receipt', body => mutate('/api/receipt', context({
  ...body, segment: body.segment || null, start: utc(body.start), end: utc(body.end)
}), '设备凭证已记录'));
bind('simulate', body => mutate('/api/simulate', context({
  ...body, delay: Number(body.delay), trim: Number(body.trim)
}), '实播凭证已生成'));
bind('makeup', body => mutate('/api/makeup', context(body), '补播版已签发', true));
refresh().catch(showError);
