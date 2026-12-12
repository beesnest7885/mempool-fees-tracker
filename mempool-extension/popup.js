import * as api from './api.js';

async function fallbackFetchMempool(path) {
    const hosts = ['https://mempool.space', 'https://mempool.emzy.de'];
    let lastError = null;
    for (const host of hosts) {
        try {
            const response = await fetch(`${host}${path}`, {
                cache: 'no-store',
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error(`Failed to fetch ${path}`);
}

function fallbackMedian(block) {
    if (!block || typeof block !== 'object') return null;
    if (typeof block.avgFee_50 === 'number') return block.avgFee_50;
    if (typeof block.medianFee === 'number') return block.medianFee;
    if (typeof block.avgFeeRate === 'number') return block.avgFeeRate;
    return null;
}

const fetchMempool = typeof api.fetchMempool === 'function'
    ? api.fetchMempool.bind(api)
    : fallbackFetchMempool;
const medianFeeFromBlock = typeof api.medianFeeFromBlock === 'function'
    ? api.medianFeeFromBlock
    : fallbackMedian;

const FEES_PATH = '/api/v1/fees/recommended';
const PRICE_PATH = '/api/v1/prices';
const BLOCKS_PATH = '/api/v1/blocks';
const FEE_REFRESH_MS = 60 * 1000;
const CHART_REFRESH_MS = 5 * 60 * 1000;
const CHART_PATHS = {
    '24h': '/api/v1/mining/blocks/fee-rates/24h',
    '1w': '/api/v1/mining/blocks/fee-rates/1w',
    '1m': '/api/v1/mining/blocks/fee-rates/1m'
};

let myChart = null;
let currentTimeWindow = '24h';
let feeAlertThreshold = null;
let lastBlockTimestamp = null;
let lastUpdated = null;
let lastRefreshFailed = false;
let refreshing = false;
let chartFetchedAt = { '24h': 0, '1w': 0, '1m': 0 };

document.addEventListener('DOMContentLoaded', () => {
    init();
});

function init() {
    setupChart();
    setupThemeToggle();
    setupTimeWindows();
    setupAlerts();
    paintCachedState();
    refresh({ forceChart: true });
    setInterval(() => refresh({ forceChart: false }), FEE_REFRESH_MS);
    setInterval(renderMeta, 1000);
}

function feeLevel(fee) {
    if (typeof fee !== 'number') return 'unknown';
    if (fee <= 30) return 'low';
    if (fee <= 60) return 'medium';
    if (fee <= 100) return 'high';
    return 'very-high';
}

function formatFee(value) {
    if (typeof value !== 'number' || Number.isNaN(value)) return '…';
    return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function formatUpdated(timestamp) {
    if (!timestamp) return 'Waiting for fees';
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 15) return 'Updated just now';
    if (seconds < 60) return `Updated ${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes === 1) return 'Updated 1 min ago';
    return `Updated ${minutes} min ago`;
}

function formatBlockAge(timestamp) {
    if (!timestamp) return 'Last block unavailable';
    const seconds = Math.max(0, Math.floor(Date.now() / 1000 - timestamp));
    if (seconds < 60) return `Last block ${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `Last block ${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `Last block ${hours}h ago`;
}

function renderMeta() {
    const blockEl = document.getElementById('lastBlockMined');
    const statusEl = document.getElementById('status');
    if (blockEl) blockEl.textContent = formatBlockAge(lastBlockTimestamp);
    if (!statusEl) return;
    if (lastRefreshFailed && !lastUpdated) {
        statusEl.textContent = "Couldn't reach mempool";
    } else if (lastRefreshFailed) {
        statusEl.textContent = `Couldn't refresh · ${formatUpdated(lastUpdated).replace('Updated ', '')}`;
    } else {
        statusEl.textContent = formatUpdated(lastUpdated);
    }
    statusEl.parentElement.classList.toggle('stale', Boolean(lastRefreshFailed));
}

function showFees(data, updatedAt) {
    if (!data || typeof data.fastestFee !== 'number') return;

    const card = document.getElementById('fastestFeeCard');
    const fastest = document.getElementById('fastestFeeValue');
    if (fastest) fastest.textContent = formatFee(data.fastestFee);
    if (card) {
        card.classList.remove('level-unknown', 'level-low', 'level-medium', 'level-high', 'level-very-high');
        card.classList.add(`level-${feeLevel(data.fastestFee)}`);
    }

    const half = document.getElementById('halfHourFeeValue');
    const hour = document.getElementById('hourFeeValue');
    const minimum = document.getElementById('minimumFeeValue');
    if (half) half.textContent = formatFee(data.halfHourFee);
    if (hour) hour.textContent = formatFee(data.hourFee);
    if (minimum) minimum.textContent = formatFee(data.minimumFee);

    lastUpdated = updatedAt || lastUpdated;
    updateAlertIndicator(data.fastestFee);
    renderMeta();
}

function showPrice(data) {
    const el = document.getElementById('btcPriceValue');
    if (!el || !data || typeof data.USD !== 'number') return;
    el.textContent = `BTC $${Math.round(data.USD).toLocaleString()}`;
}

function updateAlertIndicator(fastestFee) {
    const el = document.getElementById('alertIndicator');
    if (!el) return;
    const hit = typeof feeAlertThreshold === 'number' && fastestFee <= feeAlertThreshold;
    el.hidden = !hit;
}

function paintCachedState() {
    chrome.storage.local.get(['feeData', 'lastUpdated', 'feeAlertThreshold', 'btcPrice', 'lastBlockTimestamp'], (result) => {
        const cachedAt = result.lastUpdated || 0;
        if (result.feeData && (!lastUpdated || cachedAt >= lastUpdated)) {
            showFees(result.feeData, result.lastUpdated);
        }
        if (typeof result.feeAlertThreshold === 'number') {
            feeAlertThreshold = result.feeAlertThreshold;
            updateAlertUI(feeAlertThreshold);
            const input = document.getElementById('alertThreshold');
            if (input) input.value = feeAlertThreshold;
            const fastest = result.feeData && result.feeData.fastestFee;
            if (typeof fastest === 'number') updateAlertIndicator(fastest);
        }
        if (result.btcPrice) showPrice(result.btcPrice);
        if (result.lastBlockTimestamp && !lastBlockTimestamp) {
            lastBlockTimestamp = result.lastBlockTimestamp;
            renderMeta();
        }
    });

    const cachedChart = readChartCache(currentTimeWindow);
    if (cachedChart) updateChart(cachedChart);
}

async function refresh({ forceChart }) {
    if (refreshing) return;
    refreshing = true;

    try {
        try {
            const fees = await fetchMempool(FEES_PATH);
            const updatedAt = Date.now();
            lastRefreshFailed = false;
            showFees(fees, updatedAt);
            chrome.storage.local.set({ feeData: fees, lastUpdated: updatedAt, lastSuccessfulFetch: updatedAt });
        } catch (error) {
            console.error('Fee refresh failed:', error);
            lastRefreshFailed = true;
            renderMeta();
        }

        try {
            const price = await fetchMempool(PRICE_PATH);
            showPrice(price);
            chrome.storage.local.set({ btcPrice: price });
        } catch (error) {
            console.warn('Price refresh failed:', error);
        }

        try {
            const blocks = await fetchMempool(BLOCKS_PATH);
            if (Array.isArray(blocks) && blocks[0] && typeof blocks[0].timestamp === 'number') {
                lastBlockTimestamp = blocks[0].timestamp;
                chrome.storage.local.set({ lastBlockTimestamp });
                renderMeta();
            }
        } catch (error) {
            console.warn('Block refresh failed:', error);
        }

        const chartAge = Date.now() - (chartFetchedAt[currentTimeWindow] || 0);
        if (forceChart || chartAge >= CHART_REFRESH_MS) {
            await refreshChart();
        }
    } finally {
        refreshing = false;
    }
}

async function refreshChart() {
    try {
        const data = await fetchMempool(CHART_PATHS[currentTimeWindow]);
        updateChart(data);
        writeChartCache(currentTimeWindow, data);
        chartFetchedAt[currentTimeWindow] = Date.now();
    } catch (error) {
        console.error('Chart refresh failed:', error);
        const cached = readChartCache(currentTimeWindow);
        if (cached) updateChart(cached);
    }
}

function readChartCache(windowKey) {
    try {
        const raw = localStorage.getItem(`blockData_${windowKey}`);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        return null;
    }
}

function writeChartCache(windowKey, data) {
    try {
        localStorage.setItem(`blockData_${windowKey}`, JSON.stringify(data));
    } catch (error) {
        console.warn('Could not cache chart data:', error);
    }
}

function pointsFromBlocks(blocks) {
    if (!Array.isArray(blocks)) return [];
    return blocks.map((block) => {
        const fee = medianFeeFromBlock(block);
        const timestamp = typeof block.timestamp === 'number' ? block.timestamp : block.time;
        if (typeof fee !== 'number' || typeof timestamp !== 'number') return null;
        return { fee, timestamp };
    }).filter(Boolean);
}

function thinPoints(points, maxPoints = 320) {
    if (points.length <= maxPoints) return points;
    const step = (points.length - 1) / (maxPoints - 1);
    const sampled = [];
    for (let i = 0; i < maxPoints; i++) {
        sampled.push(points[Math.round(i * step)]);
    }
    return sampled;
}

function formatBlockTime(date) {
    if (currentTimeWindow === '24h') {
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    if (currentTimeWindow === '1w') {
        return date.toLocaleDateString([], { weekday: 'short', day: 'numeric' });
    }
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function setupChart() {
    if (typeof Chart === 'undefined') return;
    const canvas = document.getElementById('myChart');
    if (!canvas) return;
    if (myChart) myChart.destroy();

    const light = document.body.classList.contains('light-mode');
    const tick = light ? '#333' : '#f5f5f5';
    const grid = light ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)';

    myChart = new Chart(canvas, {
        type: 'line',
        data: {
            labels: [],
            datasets: [{
                label: 'Median fee',
                data: [],
                borderColor: '#f7931a',
                backgroundColor: 'rgba(247, 147, 26, 0.16)',
                borderWidth: 2,
                pointRadius: 0,
                pointHoverRadius: 3,
                tension: 0.25,
                fill: true
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: { legend: { display: false } },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: { color: tick, maxRotation: 0, autoSkip: true, maxTicksLimit: 5 }
                },
                y: {
                    beginAtZero: true,
                    grid: { color: grid },
                    ticks: {
                        color: tick,
                        maxTicksLimit: 5,
                        callback: (value) => `${value}`
                    }
                }
            }
        }
    });
}

function updateChart(data) {
    if (!myChart) setupChart();
    if (!myChart) return;

    const points = thinPoints(pointsFromBlocks(data));
    myChart.data.labels = points.map((point) => formatBlockTime(new Date(point.timestamp * 1000)));
    myChart.data.datasets[0].data = points.map((point) => point.fee);
    myChart.update();
}

function setupThemeToggle() {
    const toggle = document.getElementById('themeToggle');
    const applyTheme = (theme) => {
        document.body.classList.toggle('light-mode', theme === 'light');
        const labels = myChart ? [...myChart.data.labels] : null;
        const values = myChart ? [...myChart.data.datasets[0].data] : null;
        setupChart();
        if (myChart && labels && values) {
            myChart.data.labels = labels;
            myChart.data.datasets[0].data = values;
            myChart.update();
        }
    };

    chrome.storage.local.get('theme', (result) => applyTheme(result.theme || 'dark'));
    toggle.addEventListener('click', () => {
        const next = document.body.classList.contains('light-mode') ? 'dark' : 'light';
        chrome.storage.local.set({ theme: next });
        applyTheme(next);
    });
}

function setupTimeWindows() {
    document.querySelectorAll('.time-window-btn').forEach((button) => {
        button.addEventListener('click', () => {
            document.querySelectorAll('.time-window-btn').forEach((item) => item.classList.remove('active'));
            button.classList.add('active');
            currentTimeWindow = button.getAttribute('data-window');
            const cached = readChartCache(currentTimeWindow);
            if (cached) updateChart(cached);
            refreshChart();
        });
    });
}

function setupAlerts() {
    document.getElementById('setAlertBtn').addEventListener('click', () => {
        const threshold = Number(document.getElementById('alertThreshold').value);
        if (!Number.isFinite(threshold) || threshold <= 0) return;
        feeAlertThreshold = threshold;
        updateAlertUI(threshold);
        chrome.storage.local.set({ feeAlertThreshold: threshold, alertTriggered: false });
        chrome.runtime.sendMessage({ action: 'setFeeAlert', threshold });
        const fastest = Number(document.getElementById('fastestFeeValue').textContent);
        if (Number.isFinite(fastest)) updateAlertIndicator(fastest);
    });

    document.getElementById('clearAlertBtn').addEventListener('click', () => {
        feeAlertThreshold = null;
        updateAlertUI(null);
        updateAlertIndicator(Infinity);
        chrome.storage.local.remove(['feeAlertThreshold', 'alertTriggered']);
        chrome.runtime.sendMessage({ action: 'clearFeeAlert' });
    });
}

function updateAlertUI(threshold) {
    const current = document.getElementById('currentAlert');
    const status = document.getElementById('alertStatus');
    if (current) current.textContent = threshold ? `${threshold} sat/vB` : 'None';
    if (status) {
        status.textContent = threshold ? 'Active' : 'Inactive';
        status.className = threshold ? 'alert-active' : 'alert-inactive';
    }
}
