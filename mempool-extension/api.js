const HOSTS = [
    'https://mempool.space',
    'https://mempool.emzy.de'
];

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOnce(url, timeoutMs) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(url, {
            signal: controller.signal,
            cache: 'no-store',
            credentials: 'omit',
            headers: { Accept: 'application/json' }
        });

        if (response.status === 429) {
            const retryAfter = Number(response.headers.get('retry-after'));
            const error = new Error('Mempool rate limit');
            error.status = 429;
            error.retryAfterMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : 5000;
            throw error;
        }

        if (!response.ok) {
            const error = new Error(`HTTP ${response.status}`);
            error.status = response.status;
            throw error;
        }

        const text = await response.text();
        if (!text) {
            throw new Error('Empty response');
        }
        return JSON.parse(text);
    } catch (error) {
        if (error.name === 'AbortError') {
            throw new Error('Request timed out');
        }
        throw error;
    } finally {
        clearTimeout(timeoutId);
    }
}

export async function fetchMempool(path, { timeoutMs = 12000 } = {}) {
    let lastError = null;

    for (let i = 0; i < HOSTS.length; i++) {
        const url = `${HOSTS[i]}${path}`;
        try {
            return await fetchOnce(url, timeoutMs);
        } catch (error) {
            lastError = error;
            console.warn(`Mempool request failed for ${url}:`, error.message);
            if (error.status === 429 && i < HOSTS.length - 1) {
                await sleep(Math.min(error.retryAfterMs || 2000, 8000));
            }
        }
    }

    throw lastError || new Error(`Failed to fetch ${path}`);
}

export function medianFeeFromBlock(block) {
    if (!block || typeof block !== 'object') return null;
    if (typeof block.avgFee_50 === 'number') return block.avgFee_50;
    if (typeof block.medianFee === 'number') return block.medianFee;
    if (typeof block.avgFeeRate === 'number') return block.avgFeeRate;
    return null;
}

export async function fetchRecommendedFees() {
    const data = await fetchMempool('/api/v1/fees/recommended');
    if (!data || typeof data.fastestFee !== 'number') {
        throw new Error('Invalid fee data');
    }
    return data;
}

export async function fetchFromEndpoints() {
    return fetchRecommendedFees();
}
