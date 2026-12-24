import type { NodeSnapshot } from '../types';
import { icon } from './icons';

interface BarEntry {
    label: string;
    value: number;
    symbol: string;
    tone: string;
}

type TrafficRangeKey = '5m' | '1h' | '24h';
type TrafficDirection = 'rx' | 'tx';
type TokenTotalKey = 'requests' | 'rx' | 'tx' | 'cache';

interface TrafficSample {
    start: number;
    end: number;
    rx: number;
    tx: number;
    requests?: number;
    cache?: number;
}

interface TokenBucketSample extends TrafficSample {
    requests: number;
    cache: number;
}

type TokenRow = [number, number, number, number, number];

interface TrafficData {
    now?: number;
    start?: number;
    step?: number;
    rows?: TokenRow[];
    samples?: TrafficSample[];
    axisLimit?: number;
    latest?: Partial<Record<TrafficDirection, number | null>>;
    totals?: Partial<Record<TrafficDirection, number | null>>;
}

interface TrafficViewState {
    samples: TrafficSample[];
    cutoff: number;
    scale: number;
    range: TrafficRangeKey;
    seconds: number;
    tokens: boolean;
    format: (value: number) => string;
}

interface UsageRecord {
    at: number;
    model?: string;
    input_tokens?: number;
    output_tokens?: number;
    cache_tokens?: number;
    upstream_bytes_in?: number;
    upstream_bytes_out?: number;
}

interface UsageGroup {
    requests: number;
    input: number;
    output: number;
    cache: number;
}

type UsageMetricKey = 'input' | 'output' | 'cache';

interface ChartsRuntime {
    gw_bytes_in?: number;
    gw_bytes_out?: number;
}

export interface ChartsController {
    gatewayTraffic: (
        data: unknown,
        range?: string,
        errorText?: string,
        tokens?: boolean
    ) => void;
    renderCharts: (snapshot: NodeSnapshot | null | undefined) => void;
}

export function createChartsController(): ChartsController {
    const number = new Intl.NumberFormat('zh-CN');
    const size = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
    function bytes(value: number): string {
        if (value >= 1e18) return size.format(value / 1e18) + ' EB';
        if (value >= 1e15) return size.format(value / 1e15) + ' PB';
        if (value >= 1e12) return size.format(value / 1e12) + ' TB';
        if (value >= 1e9) return size.format(value / 1e9) + ' GB';
        if (value >= 1e6) return size.format(value / 1e6) + ' MB';
        if (value >= 1e3) return size.format(value / 1e3) + ' KB';
        return number.format(value) + ' B';
    }

    function bars(
        container: HTMLElement,
        entries: readonly BarEntry[],
        formatter: (value: number) => string,
        max = Math.max(1, ...entries.map(entry => entry.value))
    ): void {
        if (!container.hasChildNodes()) {
            for (const { label, symbol, tone } of entries) {
                const row = document.createElement('div');
                row.className = 'chart-row';
                row.dataset.tone = tone;
                row.innerHTML =
                    '<dt>' +
                    icon(symbol) +
                    label +
                    '</dt><dd><span class="chart-track" aria-hidden="true"><span></span></span><span class="chart-value"></span></dd>';
                container.append(row);
            }
        }
        entries.forEach(({ value }, index) => {
            const row = container.children[index];
            if (!row) return;
            const fill = row.querySelector<HTMLElement>('.chart-track > span');
            if (fill) fill.style.width = (value / max) * 100 + '%';
            const valueEl = row.querySelector<HTMLElement>('.chart-value');
            if (valueEl) valueEl.textContent = formatter(value);
        });
    }

    const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
    function renderHistory(container: HTMLElement, records: readonly UsageRecord[]): void {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const buckets = Array.from({ length: 15 }, (_, index) => {
            const date = new Date(today);
            date.setDate(date.getDate() + index - 14);
            return { date, count: 0 };
        });
        for (const record of records) {
            const timestamp = record.at * 1000;
            const index = buckets.findIndex(
                ({ date }, i) => timestamp >= +date && timestamp < +(buckets[i + 1]?.date ?? Infinity)
            );
            if (index >= 0 && timestamp <= Date.now()) buckets[index].count++;
        }
        const signature = buckets.map(({ date, count }) => `${+date}:${count}`).join('|');
        if (container.dataset.rendered === signature) return;
        container.dataset.rendered = signature;
        const max = Math.max(1, ...buckets.map(bucket => bucket.count));
        const plot = container.querySelector<HTMLOListElement>('ol');
        if (!plot) return;
        const keyOffsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };
        buckets.forEach(({ date, count }, index) => {
            const existing = plot.children[index];
            const mark: HTMLElement =
                existing instanceof HTMLElement ? existing : plot.appendChild(document.createElement('li'));
            if (!mark.firstChild) {
                const hit = document.createElement('button');
                hit.type = 'button';
                hit.onkeydown = (event: KeyboardEvent) => {
                    const offset = keyOffsets[event.key];
                    if (!offset) return;
                    event.preventDefault();
                    const neighbor = plot.children[Math.max(0, Math.min(14, index + offset))];
                    if (neighbor?.firstChild instanceof HTMLElement) neighbor.firstChild.focus();
                };
                mark.append(hit);
            }
            const label = dateLabel.format(date) + '，' + number.format(count) + ' 次请求';
            if (mark.firstChild instanceof HTMLElement) mark.firstChild.setAttribute('aria-label', label);
            mark.dataset.empty = String(count === 0);
            mark.style.setProperty('--value', (count / max) * 100 + '%');
        });
        const firstDay = container.querySelector<HTMLElement>('[data-first-day]');
        if (firstDay) firstDay.textContent = dateLabel.format(buckets[0].date);
        const peakEl = container.querySelector<HTMLElement>('[data-peak]');
        if (peakEl) peakEl.textContent = number.format(max);
    }

    const trafficRanges: Record<TrafficRangeKey, readonly [number, string]> = {
        '5m': [300, '5 分钟'],
        '1h': [3600, '1 小时'],
        '24h': [86400, '24 小时']
    };
    const trafficGraph = document.querySelector<HTMLElement>('.traffic-graph');
    const trafficInspection = trafficGraph?.querySelector<HTMLElement>('.traffic-inspection') ?? null;
    const trafficTime = new Intl.DateTimeFormat('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    });
    let trafficView: TrafficViewState | undefined;
    let trafficPointer: number | null = null;
    let trafficKeyTime: number | null = null;

    function trafficY(rate: number, scale: number): number {
        return 125 - (122 * rate) / scale;
    }

    function findLastSample(samples: readonly TrafficSample[], time: number): TrafficSample | undefined {
        for (let i = samples.length - 1; i >= 0; i--) {
            const point = samples[i];
            if (point.start <= time && point.end >= time) return point;
        }
        return undefined;
    }

    function inspectTraffic(announce = false): void {
        if (!trafficView || !trafficGraph || !trafficInspection) return;
        const { samples, cutoff, seconds, scale } = trafficView;
        const time = trafficPointer === null ? trafficKeyTime : cutoff + trafficPointer * seconds;
        const sample = time === null ? undefined : findLastSample(samples, time);
        const announcement = trafficGraph.querySelector<HTMLElement>('.traffic-announcement');
        const tooltipTime = trafficInspection.querySelector<HTMLElement>('.traffic-tooltip-time');
        trafficInspection.hidden = time === null || !trafficView.samples.length;
        if (!sample) {
            if (announcement) announcement.textContent = '';
            if (tooltipTime) tooltipTime.textContent = '此时段无采样';
            trafficInspection.dataset.missing = 'true';
            if (time !== null) {
                trafficInspection.style.setProperty('--cursor-x', ((time - cutoff) / seconds) * 100 + '%');
                trafficInspection.classList.toggle('tooltip-left', time >= cutoff + seconds / 2);
            }
            return;
        }

        trafficInspection.dataset.missing = 'false';
        const pointTime = trafficView.tokens ? (sample.start + sample.end) / 2 : sample.end;
        const position = (pointTime - cutoff) / seconds;
        trafficInspection.style.setProperty('--cursor-x', position * 100 + '%');
        trafficInspection.classList.toggle('tooltip-left', position >= 0.5);
        const interval = trafficTime.formatRange(sample.start * 1000, sample.end * 1000);
        if (tooltipTime) tooltipTime.textContent = interval;
        for (const direction of ['rx', 'tx'] as const) {
            const marker = trafficInspection.querySelector<HTMLElement>('[data-marker="' + direction + '"]');
            if (marker) marker.style.top = (trafficY(sample[direction], scale) / 128) * 100 + '%';
            const detailEl = trafficInspection.querySelector<HTMLElement>('[data-detail="' + direction + '"]');
            if (detailEl) detailEl.textContent = trafficView.format(sample[direction]);
        }
        if (announce && announcement) {
            announcement.textContent =
                interval +
                '，' +
                (trafficView.tokens ? '输入 ' : '接收 ') +
                trafficView.format(sample.rx) +
                (trafficView.tokens ? '，输出 ' : '，发送 ') +
                trafficView.format(sample.tx);
        }
    }

    if (trafficGraph) {
        trafficGraph.addEventListener('pointermove', (event: PointerEvent) => {
            if (event.pointerType === 'touch') return;
            const { left, width } = trafficGraph.getBoundingClientRect();
            trafficPointer = Math.max(0, Math.min(1, (event.clientX - left) / width));
            trafficKeyTime = null;
            inspectTraffic();
        });
        trafficGraph.addEventListener('pointerleave', () => {
            trafficPointer = null;
            inspectTraffic();
        });
        trafficGraph.addEventListener('blur', () => {
            trafficKeyTime = null;
            inspectTraffic();
        });
        trafficGraph.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                trafficPointer = trafficKeyTime = null;
                inspectTraffic();
                return;
            }
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || !trafficView?.samples.length) return;
            event.preventDefault();
            const { samples } = trafficView;
            const keyTime = trafficKeyTime;
            const current =
                keyTime === null
                    ? -1
                    : samples.findIndex(point => point.start <= keyTime && point.end >= keyTime);
            const step = event.key === 'ArrowLeft' ? -1 : 1;
            const index = current < 0 ? samples.length - 1 : Math.max(0, Math.min(samples.length - 1, current + step));
            const { start, end } = samples[index];
            trafficPointer = null;
            trafficKeyTime = (start + end) / 2;
            inspectTraffic(true);
        });
    }

    function smoothSeries(
        samples: readonly TrafficSample[],
        direction: TrafficDirection,
        cutoff: number,
        seconds: number,
        scale: number,
        tokens: boolean
    ): string {
        if (!samples.length) return '';
        const points: Array<[number, number]> = [];
        const add = (time: number, value: number): void => {
            points.push([((time - cutoff) * 640) / seconds, trafficY(value, scale)]);
        };
        add(samples[0].start, samples[0][direction]);
        samples.forEach((sample, index) => {
            const previous = samples[index - 1];
            if (previous && previous.end < sample.start) {
                const ramp = Math.min((sample.start - previous.end) / 2, seconds / 160);
                add(previous.end, previous[direction]);
                add(previous.end + ramp, 0);
                add(sample.start - ramp, 0);
                add(sample.start, sample[direction]);
            }
            add(tokens ? (sample.start + sample.end) / 2 : sample.end, sample[direction]);
        });
        const last = samples[samples.length - 1];
        if (tokens) add(last.end, last[direction]);
        let path = 'M' + points[0].join(' ');
        for (let i = 1; i < points.length; i++) {
            const [x, y] = points[i];
            const [px, py] = points[i - 1];
            const mid = (x + px) / 2;
            path += ` C${mid} ${py} ${mid} ${y} ${x} ${y}`;
        }
        return path;
    }

    function tokenBuckets(data: TrafficData): TokenBucketSample[] {
        const startAt = data.start;
        const nowAt = data.now;
        const step = data.step;
        if (
            typeof startAt !== 'number' || !Number.isFinite(startAt) ||
            typeof nowAt !== 'number' || !Number.isFinite(nowAt) ||
            typeof step !== 'number' || !Number.isFinite(step) || step <= 0
        ) {
            return [];
        }
        const rows = new Map<number, TokenRow>((data.rows ?? []).map(row => [row[0], row]));
        const buckets: TokenBucketSample[] = [];
        for (let start = startAt; start <= nowAt; start += step) {
            const [, requests, rx, tx, cache] = rows.get(start) || [start, 0, 0, 0, 0];
            buckets.push({ start, end: Math.min(start + step, nowAt), requests, rx, tx, cache });
        }
        return buckets;
    }

    function trimTrailingZeroCliff(
        samples: readonly TrafficSample[],
        nowAt: number,
        seconds: number,
        tokens: boolean,
        step?: number
    ): TrafficSample[] {
        if (samples.length < 2) return [...samples];
        const last = samples[samples.length - 1];
        const prev = samples[samples.length - 2];
        const lastIsZero = last.rx === 0 && last.tx === 0 && (last.requests ?? 0) === 0;
        const prevHasTraffic = prev.rx > 0 || prev.tx > 0;
        if (!lastIsZero || !prevHasTraffic) return [...samples];
        if (tokens) {
            const isIncompleteBucket = typeof step === 'number' && step > 0
                ? (last.end - last.start) < step
                : true;
            return isIncompleteBucket ? samples.slice(0, -1) : [...samples];
        }
        const nearNow = (nowAt - last.start) <= Math.max(30, seconds * 0.08);
        const shortTail = (last.end - last.start) <= Math.max(20, seconds * 0.06);
        return (nearNow && shortTail) ? samples.slice(0, -1) : [...samples];
    }

    function gatewayTraffic(
        data: unknown,
        range: string = '5m',
        errorText = '',
        tokens = false
    ): void {
        const chart = document.getElementById('traffic');
        if (!chart) return;
        const safeRange: TrafficRangeKey =
            range === '5m' || range === '1h' || range === '24h' ? range : '5m';
        const trafficData = (data && typeof data === 'object') ? (data as TrafficData) : null;
        const [windowSeconds, label] = trafficRanges[safeRange];
        const rawSamples: TrafficSample[] = tokens && trafficData
            ? tokenBuckets(trafficData)
            : trafficData?.samples || [];
        const cutoff = tokens && trafficData ? (trafficData.start ?? 0) : (trafficData?.now || 0) - windowSeconds;
        const nowAt = trafficData?.now ?? cutoff + windowSeconds;
        const seconds = Math.max(1, nowAt - cutoff);
        const samples = trimTrailingZeroCliff(rawSamples, nowAt, seconds, tokens, trafficData?.step);
        const peak = samples.reduce((max, sample) => Math.max(max, sample.rx, sample.tx), 0);
        const scale = trafficData?.axisLimit ?? Math.max(1, Math.ceil(peak));
        const format = tokens
            ? (value: number) => number.format(value)
            : (value: number) => bytes(Math.round(value)) + '/s';
        const totals: Partial<Record<TokenTotalKey, number>> = {};
        const tokenTotalsEl = chart.querySelector<HTMLElement>('#token-totals');
        if (tokenTotalsEl) tokenTotalsEl.hidden = !tokens;
        const tableEl = chart.querySelector<HTMLElement>('table');
        if (tableEl) tableEl.hidden = tokens;
        if (!tokens && trafficData) {
            const gwIn = document.getElementById('total-gw-in');
            const gwOut = document.getElementById('total-gw-out');
            const apiRx = trafficData.totals?.rx;
            const apiTx = trafficData.totals?.tx;
            if (typeof apiRx === 'number' && Number.isFinite(apiRx)) {
                if (gwIn) gwIn.textContent = bytes(Math.max(0, Math.round(apiRx)));
            } else if (gwIn && (gwIn.textContent === '—' || gwIn.textContent === '0 B') && rawSamples.length > 0) {
                const integralRx = rawSamples.reduce(
                    (sum, s) => sum + Math.max(0, s.rx * Math.max(0, s.end - s.start)),
                    0
                );
                if (integralRx > 0 || gwIn.textContent === '—') {
                    gwIn.textContent = bytes(Math.round(integralRx));
                }
            }
            if (typeof apiTx === 'number' && Number.isFinite(apiTx)) {
                if (gwOut) gwOut.textContent = bytes(Math.max(0, Math.round(apiTx)));
            } else if (gwOut && (gwOut.textContent === '—' || gwOut.textContent === '0 B') && rawSamples.length > 0) {
                const integralTx = rawSamples.reduce(
                    (sum, s) => sum + Math.max(0, s.tx * Math.max(0, s.end - s.start)),
                    0
                );
                if (integralTx > 0 || gwOut.textContent === '—') {
                    gwOut.textContent = bytes(Math.round(integralTx));
                }
            }
        }
        for (const cell of chart.querySelectorAll<HTMLElement>('[data-total]')) {
            const key = cell.dataset.total as TokenTotalKey | undefined;
            if (!key) continue;
            const totalValue = tokens
                ? rawSamples.reduce((sum, sample) => sum + (sample[key] ?? 0), 0)
                : 0;
            totals[key] = totalValue;
            cell.textContent = trafficData ? number.format(totalValue) : '—';
        }
        for (const direction of ['rx', 'tx'] as const) {
            const incoming = direction === 'rx';
            const legend = tokens
                ? incoming
                    ? '输入'
                    : '输出'
                : incoming
                    ? '↓ 远程接收'
                    : '↑ 远程发送';
            const legendEl = chart.querySelector<HTMLElement>('[data-legend="' + direction + '"]');
            if (legendEl) legendEl.textContent = legend;
            const detailLabelEl = chart.querySelector<HTMLElement>('[data-detail-label="' + direction + '"]');
            if (detailLabelEl) detailLabelEl.textContent = legend;
            const value = tokens && trafficData ? totals[direction] : trafficData?.latest?.[direction];
            const rateEl = chart.querySelector<HTMLElement>('[data-rate="' + direction + '"]');
            if (rateEl) rateEl.textContent = value == null ? '—' : format(value);
            const seriesEl = chart.querySelector<SVGPathElement>('[data-series="' + direction + '"]');
            seriesEl?.setAttribute('d', smoothSeries(samples, direction, cutoff, seconds, scale, tokens));
        }
        const gapLabel = chart.querySelector<HTMLElement>('.traffic-gap');
        let gapStart = 0;
        let gapWidth = 0;
        if (!tokens) {
            for (let index = 1; index < samples.length; index++) {
                const start = samples[index - 1].end;
                const width = samples[index].start - start;
                if (width > gapWidth) {
                    gapStart = start;
                    gapWidth = width;
                }
            }
        }
        if (gapLabel) {
            gapLabel.hidden = gapWidth / seconds < 0.16;
            if (!gapLabel.hidden) {
                gapLabel.style.left = ((gapStart + gapWidth / 2 - cutoff) / seconds) * 100 + '%';
            }
        }
        const empty = !trafficData
            ? errorText
            : tokens && !totals.requests
                ? '此时段暂无请求'
                : samples.length
                    ? ''
                    : '等待远程访问流量数据';
        const emptyEl = chart.querySelector<HTMLElement>('.traffic-empty');
        if (emptyEl) emptyEl.textContent = empty;
        const scaleEl = chart.querySelector<HTMLElement>('.traffic-scale');
        if (scaleEl) {
            scaleEl.textContent = (tokens ? peak : trafficData) ? format(scale) + (tokens ? ' Token' : '') : '';
        }
        const trafficStart = document.getElementById('traffic-start');
        if (trafficStart) {
            trafficStart.textContent = tokens && trafficData
                ? new Date(cutoff * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                : label + '前';
        }
        const trafficMid = document.getElementById('traffic-mid');
        if (trafficMid) {
            trafficMid.textContent = trafficData
                ? new Date((cutoff + seconds / 2) * 1000).toLocaleTimeString('zh-CN', {
                      hour: '2-digit',
                      minute: '2-digit'
                  })
                : '';
        }
        const title = tokens ? 'Token 用量' : '远程访问收发速率';
        trafficGraph?.setAttribute('aria-label', title + '趋势，可用左右方向键查看详情');
        chart
            .querySelector('svg')
            ?.setAttribute('aria-label', '近 ' + label + title + '，' + (empty || '最高 ' + format(peak)));
        if (safeRange !== trafficView?.range || tokens !== trafficView?.tokens) trafficKeyTime = null;
        trafficView = { samples, cutoff, scale, range: safeRange, seconds, tokens, format };
        inspectTraffic();
    }

    let usageRecords: UsageRecord[] = [];
    const usageModel = document.getElementById('usage-model') as HTMLSelectElement | null;
    const usagePeriod = document.getElementById('usage-period');
    let usageView = 'model';
    const usageViews = document.querySelectorAll<HTMLButtonElement>('[data-usage-view]');

    function modelUsageChart(rows: ReadonlyArray<[string, UsageGroup]>, peak: number): HTMLTableElement {
        const table = document.createElement('table');
        table.className = 'model-usage-chart';
        table.setAttribute('aria-label', '各模型 Token 用量对比');
        const header = table.createTHead().insertRow();
        const metrics: ReadonlyArray<readonly [UsageMetricKey, string]> = [
            ['input', '输入'],
            ['output', '输出'],
            ['cache', '缓存输入']
        ];
        for (const label of ['模型', '请求', ...metrics.map(([, metricLabel]) => metricLabel)]) {
            const th = document.createElement('th');
            th.scope = 'col';
            th.textContent = label;
            header.append(th);
        }
        const body = table.createTBody();
        for (const [name, usage] of rows) {
            const row = body.insertRow();
            const model = document.createElement('th');
            model.scope = 'row';
            model.textContent = name;
            row.append(model);
            row.insertCell().textContent = number.format(usage.requests);
            for (const [metric] of metrics) {
                const cell = row.insertCell();
                cell.textContent = number.format(usage[metric]);
                const track = document.createElement('span');
                track.className = 'usage-meter';
                track.dataset.metric = metric;
                track.setAttribute('aria-hidden', 'true');
                const fill = document.createElement('span');
                fill.style.width = (100 * usage[metric]) / peak + '%';
                track.append(fill);
                cell.append(track);
            }
        }
        return table;
    }

    function renderUsage(): void {
        const chart = document.querySelector<HTMLElement>('[data-token-chart]');
        const host = document.getElementById('usage-breakdown');
        if (!usagePeriod || !usageModel || !chart || !host) return;
        const checkedInput = usagePeriod.querySelector<HTMLInputElement>('input:checked');
        const days = Number(checkedInput?.value || 0);
        const cutoff = days ? Date.now() / 1000 - days * 86400 : 0;
        usageModel.hidden = usageView === 'model';
        const selectedModel = usageModel.hidden ? '' : usageModel.value;
        const groups = new Map<string, UsageGroup>();
        let requests = 0;
        for (const record of usageRecords) {
            const model = record.model || '未知模型';
            if (record.at < cutoff || (selectedModel && model !== selectedModel)) continue;
            const key =
                usageView === 'total'
                    ? ''
                    : usageView === 'model'
                        ? model
                        : new Date(record.at * 1000).toLocaleDateString('sv-SE');
            const group = groups.get(key) || { requests: 0, input: 0, output: 0, cache: 0 };
            requests++;
            group.requests++;
            group.input += record.input_tokens || 0;
            group.output += record.output_tokens || 0;
            group.cache += record.cache_tokens || 0;
            groups.set(key, group);
        }
        const requestsEl = chart.querySelector<HTMLElement>('[data-requests]');
        if (requestsEl) requestsEl.textContent = number.format(requests);
        const rows = [...groups.entries()].sort(([a, x], [b, y]) =>
            usageView === 'day'
                ? b.localeCompare(a)
                : y.input + y.output - (x.input + x.output) || a.localeCompare(b)
        );
        const signature = JSON.stringify([usageView, rows]);
        if (host.dataset.chart === signature) return;
        host.dataset.chart = signature;
        host.replaceChildren();
        if (!rows.length) {
            host.textContent = '所选范围暂无请求';
            return;
        }
        const max = Math.max(1, ...rows.map(([, g]) => Math.max(g.input, g.output, g.cache)));
        if (usageView === 'model') {
            host.append(modelUsageChart(rows, max));
            return;
        }
        for (const [name, g] of rows) {
            const group = document.createElement('div');
            group.className = 'usage-series';
            if (name) {
                const heading = document.createElement('h3');
                const count = document.createElement('small');
                heading.textContent = name;
                count.textContent = number.format(g.requests) + ' 次请求';
                heading.append(count);
                group.append(heading);
            }
            const plot = document.createElement('dl');
            plot.className = 'chart-bars';
            bars(
                plot,
                [
                    { label: '输入', value: g.input, symbol: 'down', tone: 'cool' },
                    { label: '输出', value: g.output, symbol: 'up', tone: 'warm' },
                    { label: '缓存输入', value: g.cache, symbol: 'models', tone: 'neutral' }
                ],
                value => number.format(value),
                max
            );
            group.append(plot);
            host.append(group);
        }
    }

    for (const control of [usagePeriod, usageModel]) {
        control?.addEventListener('change', renderUsage);
    }
    for (const button of usageViews) {
        button.onclick = () => {
            usageView = button.dataset.usageView || 'model';
            for (const item of usageViews) item.setAttribute('aria-pressed', String(item === button));
            renderUsage();
        };
    }

    function renderCharts(snapshot: NodeSnapshot | null | undefined): void {
        if (!snapshot) return;
        const rawRecords = snapshot.records;
        usageRecords = Array.isArray(rawRecords) ? (rawRecords as UsageRecord[]) : [];
        if (usageModel) {
            const names = [...new Set(usageRecords.map(r => r.model || '未知模型'))].sort();
            const selected = usageModel.value;
            if (JSON.stringify(names) !== usageModel.dataset.names) {
                usageModel.dataset.names = JSON.stringify(names);
                usageModel.replaceChildren(
                    new Option('全部模型', ''),
                    ...names.map(name => new Option(name, name))
                );
                if (names.includes(selected)) usageModel.value = selected;
            }
            renderUsage();
        }
        const totals = { upstreamIn: 0, upstreamOut: 0 };
        for (const record of usageRecords) {
            totals.upstreamIn += record.upstream_bytes_in || 0;
            totals.upstreamOut += record.upstream_bytes_out || 0;
        }
        const historyEl = document.querySelector<HTMLElement>('[data-request-history]');
        if (historyEl) renderHistory(historyEl, usageRecords);
        const gwIn = document.getElementById('total-gw-in');
        const gwOut = document.getElementById('total-gw-out');
        const upIn = document.getElementById('total-up-in');
        const upOut = document.getElementById('total-up-out');
        const runtime =
            snapshot.runtime && typeof snapshot.runtime === 'object'
                ? (snapshot.runtime as ChartsRuntime)
                : undefined;
        if (gwIn) gwIn.textContent = bytes(runtime?.gw_bytes_in || 0);
        if (gwOut) gwOut.textContent = bytes(runtime?.gw_bytes_out || 0);
        if (upIn) upIn.textContent = bytes(totals.upstreamIn);
        if (upOut) upOut.textContent = bytes(totals.upstreamOut);
    }

    return {
        gatewayTraffic,
        renderCharts
    };
}
