import puppeteer, { type Browser, type Page } from "puppeteer";
import ENV from "./env.js";
import type { ChannelListResponse, PlaybackResponse, ProgrammeGuideResponse } from "./types.js";

let browserInstance: Browser | null = null;
let apiPage: Page | null = null;
let channelListCache: { data: ChannelListResponse; expiresAt: number } | null = null;
let channelListRequest: Promise<ChannelListResponse> | null = null;
const livePlaybackCache = new Map<number, { data: PlaybackResponse; expiresAt: number }>();
const livePlaybackRequests = new Map<number, Promise<PlaybackResponse>>();
const CHANNEL_LIST_CACHE_MS = 60 * 60 * 1000;
const LIVE_PLAYBACK_CACHE_MS = 30 * 60 * 1000;
let apiBackoffUntil = 0;

const waitForApiBackoff = async (): Promise<void> => {
    while (apiBackoffUntil > Date.now()) {
        const remainingMs = apiBackoffUntil - Date.now();
        await new Promise((resolve) => setTimeout(resolve, Math.min(remainingMs, 60_000)));
    }
};

const retryAfterDelay = (header: string | null): number => {
    if (header) {
        const seconds = Number(header);
        if (Number.isFinite(seconds) && seconds > 0) {
            return seconds * 1000;
        }
        const retryAt = Date.parse(header);
        if (Number.isFinite(retryAt) && retryAt > Date.now()) {
            return retryAt - Date.now();
        }
    }
    return 60_000;
};

const getApiPage = async (): Promise<Page> => {
    const browser = await getBrowser();
    if (!apiPage || apiPage.isClosed()) {
        apiPage = await browser.newPage();
        await apiPage.goto(ENV.URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    }
    return apiPage;
};

export const getBrowser = async (): Promise<Browser> => {
    if (!browserInstance) {
        browserInstance = await puppeteer.launch({
            headless: ENV.HEADLESS,
            args: ["--no-sandbox", "--disable-setuid-sandbox", "--mute-audio"],
        });
    }
    return browserInstance;
};

export const loginToMobilTV = async (): Promise<void> => {
    const page = await getApiPage();
    const login = await page.evaluate(async ({ username, password }) => {
        const sessionResponse = await fetch("/api/auth/session", {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
        });
        const session = await sessionResponse.json();
        if (session.authenticated) {
            return { authenticated: true };
        }

        const loginResponse = await fetch("/api/auth/login", {
            method: "POST",
            credentials: "same-origin",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                "X-CSRF-Token": session.csrfToken,
            },
            body: JSON.stringify({ username, password }),
        });
        if (!loginResponse.ok) {
            return { authenticated: false, status: loginResponse.status };
        }

        const refreshedResponse = await fetch("/api/auth/session", {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
        });
        const refreshedSession = await refreshedResponse.json();
        return { authenticated: Boolean(refreshedSession.authenticated) };
    }, { username: ENV.TARRUSER, password: ENV.TARRPASS });

    if (!login.authenticated) {
        throw new Error(`Tarr login failed${'status' in login ? ` (HTTP ${login.status})` : ''}`);
    }
};

const apiRequest = async <T>(path: string, method: "GET" | "POST", body?: unknown): Promise<T> => {
    await waitForApiBackoff();

    const page = await getApiPage();
    const result = await page.evaluate(async ({ path, method, body }) => {
        let csrfToken: string | undefined;
        if (method !== "GET") {
            const sessionResponse = await fetch("/api/auth/session", {
                credentials: "same-origin",
                headers: { Accept: "application/json" },
            });
            const session = await sessionResponse.json();
            if (!session.authenticated) {
                return { status: 401, data: null };
            }
            csrfToken = session.csrfToken;
        }

        const headers: Record<string, string> = { Accept: "application/json" };
        if (body !== undefined) {
            headers["Content-Type"] = "application/json";
        }
        if (csrfToken) {
            headers["X-CSRF-Token"] = csrfToken;
        }

        const response = await fetch(path, {
            method,
            credentials: "same-origin",
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const data = await response.json().catch(() => null);
        return {
            status: response.status,
            data,
            retryAfter: response.headers.get("retry-after"),
        };
    }, { path, method, body });

    if (result.status === 429) {
        apiBackoffUntil = Math.max(apiBackoffUntil, Date.now() + retryAfterDelay(result.retryAfter ?? null));
    }

    if (result.status < 200 || result.status >= 300) {
        const errorCode = result.data?.error?.code;
        throw new Error(`Tarr API ${method} ${path} failed (HTTP ${result.status}${errorCode ? `: ${errorCode}` : ''})`);
    }
    if (result.data === null) {
        throw new Error(`Tarr API ${method} ${path} returned invalid JSON`);
    }
    return result.data as T;
};

export const getChannelList = async (): Promise<ChannelListResponse> => {
    if (channelListCache && channelListCache.expiresAt > Date.now()) {
        return channelListCache.data;
    }
    if (channelListRequest) {
        return channelListRequest;
    }

    channelListRequest = apiRequest<ChannelListResponse>("/api/channels", "GET").then((response) => {
        if (!Array.isArray(response.channels)) {
            throw new Error("Tarr channel list response has an invalid structure");
        }
        channelListCache = { data: response, expiresAt: Date.now() + CHANNEL_LIST_CACHE_MS };
        return response;
    });
    try {
        return await channelListRequest;
    } finally {
        channelListRequest = null;
    }
};

export const getProgrammeGuide = async (day: number): Promise<{
    channelList: ChannelListResponse;
    guide: ProgrammeGuideResponse;
}> => {
    if (!Number.isInteger(day)) {
        throw new RangeError("Guide day must be an integer offset");
    }

    const channelList = await getChannelList();
    const channelIds = channelList.channels.map((channel) => channel.id);
    const batches: number[][] = [];
    for (let index = 0; index < channelIds.length; index += 20) {
        batches.push(channelIds.slice(index, index + 20));
    }
    if (batches.length === 0) {
        throw new Error("Tarr returned no channels for the programme guide");
    }

    const requestBatch = (ids: number[], dayOffset: number) => {
        const query = new URLSearchParams({
            channelIds: ids.join(","),
            day: String(dayOffset),
        });
        return apiRequest<ProgrammeGuideResponse>(`/api/epg?${query}`, "GET");
    };

    const todayBatch = await requestBatch(batches[0]!, 0);
    if (day < todayBatch.dayRange.min || day > todayBatch.dayRange.max) {
        throw new RangeError(
            `Guide day must be between ${todayBatch.dayRange.min} and ${todayBatch.dayRange.max}`
        );
    }

    const waitBetweenRequests = () => new Promise((resolve) => setTimeout(resolve, 1000));
    const firstBatch = day === 0
        ? todayBatch
        : await (async () => {
            await waitBetweenRequests();
            return requestBatch(batches[0]!, day);
        })();
    const remainingBatches: ProgrammeGuideResponse[] = [];
    for (const batch of batches.slice(1)) {
        await waitBetweenRequests();
        remainingBatches.push(await requestBatch(batch, day));
    }
    return {
        channelList,
        guide: {
            ...firstBatch,
            channels: [
                ...firstBatch.channels,
                ...remainingBatches.flatMap((batch) => batch.channels),
            ],
        },
    };
};

export const startLivePlayback = async (channelId: number): Promise<PlaybackResponse> => {
    const cached = livePlaybackCache.get(channelId);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.data;
    }
    if (cached) {
        livePlaybackCache.delete(channelId);
    }

    const inProgress = livePlaybackRequests.get(channelId);
    if (inProgress) {
        return inProgress;
    }

    const request = (async () => {
        const playback = await apiRequest<PlaybackResponse>("/api/playback/live", "POST", { channelId });
        if (!playback.playbackId || !playback.streamUrl) {
            throw new Error("Tarr live playback response is missing its playback URL");
        }
        const streamUrl = new URL(playback.streamUrl);
        if (streamUrl.protocol !== "https:" && streamUrl.protocol !== "http:") {
            throw new Error("Tarr returned an unsupported stream URL");
        }
        livePlaybackCache.set(channelId, {
            data: playback,
            expiresAt: Date.now() + LIVE_PLAYBACK_CACHE_MS,
        });
        return playback;
    })();
    livePlaybackRequests.set(channelId, request);

    try {
        return await request;
    } finally {
        livePlaybackRequests.delete(channelId);
    }
};

export const invalidateLivePlayback = (channelId: number): void => {
    livePlaybackCache.delete(channelId);
};

export const closeBrowser = async (): Promise<void> => {
    if (!browserInstance) {
        return;
    }
    await browserInstance.close();
    browserInstance = null;
    apiPage = null;
};
