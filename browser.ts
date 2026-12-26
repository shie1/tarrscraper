import puppeteer, { type Browser, type Page } from "puppeteer";
import ENV from "./env.js";
import type { ChannelListResponse, PlaybackResponse, ProgrammeGuideResponse } from "./types.js";

let browserInstance: Browser | null = null;
let apiPage: Page | null = null;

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
        return { status: response.status, data };
    }, { path, method, body });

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
    const response = await apiRequest<ChannelListResponse>("/api/channels", "GET");
    if (!Array.isArray(response.channels)) {
        throw new Error("Tarr channel list response has an invalid structure");
    }
    return response;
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

    const firstBatch = day === 0 ? todayBatch : await requestBatch(batches[0]!, day);
    const remainingBatches = await Promise.all(batches.slice(1).map((batch) => requestBatch(batch, day)));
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
    const playback = await apiRequest<PlaybackResponse>("/api/playback/live", "POST", { channelId });
    if (!playback.playbackId || !playback.streamUrl) {
        throw new Error("Tarr live playback response is missing its playback URL");
    }
    const streamUrl = new URL(playback.streamUrl);
    if (streamUrl.protocol !== "https:" && streamUrl.protocol !== "http:") {
        throw new Error("Tarr returned an unsupported stream URL");
    }
    return playback;
};

export const closeBrowser = async (): Promise<void> => {
    if (!browserInstance) {
        return;
    }
    await browserInstance.close();
    browserInstance = null;
    apiPage = null;
};
