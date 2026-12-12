import * as api from './api.js';

async function fetchRecommendedFees() {
    if (typeof api.fetchRecommendedFees === 'function') {
        return api.fetchRecommendedFees();
    }
    if (typeof api.fetchFromEndpoints === 'function') {
        const data = await api.fetchFromEndpoints();
        if (!data || typeof data.fastestFee !== 'number') {
            throw new Error('Invalid fee data');
        }
        return data;
    }
    throw new Error('api.js has no fee export');
}

const BADGE_COLORS = {
    LOW: '#00c853',
    MEDIUM: '#ff9100',
    HIGH: '#ff1744',
    VERY_HIGH: '#111111'
};

const ALARM = 'fetchFees';
const PERIOD_MINUTES = 1;

let feeAlertThreshold = null;
let alertTriggered = false;
let fetching = false;

function badgeColor(fee) {
    if (fee <= 30) return BADGE_COLORS.LOW;
    if (fee <= 60) return BADGE_COLORS.MEDIUM;
    if (fee <= 100) return BADGE_COLORS.HIGH;
    return BADGE_COLORS.VERY_HIGH;
}

function updatedLabel(timestamp) {
    if (!timestamp) return 'not yet updated';
    const minutes = Math.floor((Date.now() - timestamp) / 60000);
    if (minutes <= 0) return 'updated just now';
    if (minutes === 1) return 'updated 1 min ago';
    return `updated ${minutes} min ago`;
}

function applyBadge(data, updatedAt, refreshFailed) {
    const fee = data.fastestFee;
    chrome.action.setBadgeText({ text: String(fee) });
    chrome.action.setBadgeBackgroundColor({ color: badgeColor(fee) });
    const freshness = refreshFailed
        ? `${updatedLabel(updatedAt)} · last refresh failed`
        : updatedLabel(updatedAt);
    chrome.action.setTitle({
        title: `Fastest fee ${fee} sat/vB · ${freshness}`
    });
}

async function loadAlertSettings() {
    const result = await chrome.storage.local.get(['feeAlertThreshold', 'alertTriggered']);
    feeAlertThreshold = typeof result.feeAlertThreshold === 'number' ? result.feeAlertThreshold : null;
    alertTriggered = Boolean(result.alertTriggered);
}

function checkAndSendAlert(currentFee) {
    if (!feeAlertThreshold) return;

    if (currentFee > feeAlertThreshold) {
        if (alertTriggered) {
            alertTriggered = false;
            chrome.storage.local.set({ alertTriggered: false });
        }
        return;
    }

    if (alertTriggered) return;

    chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icon.png',
        title: 'Bitcoin fee alert',
        message: `Fastest fee is ${currentFee} sat/vB, at or below your alert of ${feeAlertThreshold} sat/vB.`,
        priority: 2
    });

    alertTriggered = true;
    chrome.storage.local.set({ alertTriggered: true });
}

async function showCachedFee(refreshFailed) {
    const cached = await chrome.storage.local.get(['feeData', 'lastUpdated']);
    if (!cached.feeData || typeof cached.feeData.fastestFee !== 'number') {
        chrome.action.setBadgeText({ text: '' });
        chrome.action.setTitle({ title: 'Bitcoin fee rates · waiting for data' });
        return;
    }
    applyBadge(cached.feeData, cached.lastUpdated, refreshFailed);
}

async function fetchDataAndUpdateBadge() {
    if (fetching) return;
    fetching = true;

    try {
        await loadAlertSettings();
        const data = await fetchRecommendedFees();
        const lastUpdated = Date.now();
        await chrome.storage.local.set({
            feeData: data,
            lastUpdated,
            lastSuccessfulFetch: lastUpdated
        });
        applyBadge(data, lastUpdated, false);
        checkAndSendAlert(data.fastestFee);
    } catch (error) {
        console.error('Fee refresh failed:', error);
        await showCachedFee(true);
    } finally {
        fetching = false;
    }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'setFeeAlert') {
        const threshold = Number(message.threshold);
        if (!Number.isFinite(threshold) || threshold <= 0) {
            sendResponse({ success: false, message: 'Invalid threshold' });
            return;
        }
        feeAlertThreshold = threshold;
        alertTriggered = false;
        chrome.storage.local.set({ feeAlertThreshold: threshold, alertTriggered: false }, () => {
            sendResponse({ success: true });
        });
        return true;
    }

    if (message.action === 'clearFeeAlert') {
        feeAlertThreshold = null;
        alertTriggered = false;
        chrome.storage.local.remove(['feeAlertThreshold', 'alertTriggered'], () => {
            sendResponse({ success: true });
        });
        return true;
    }
});

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) {
        fetchDataAndUpdateBadge();
    }
});

chrome.runtime.onStartup.addListener(() => {
    fetchDataAndUpdateBadge();
});

chrome.alarms.create(ALARM, { periodInMinutes: PERIOD_MINUTES });
fetchDataAndUpdateBadge();
