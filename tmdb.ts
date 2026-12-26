import axios from "axios";
import type { GuideShow, ProgrammeGuideResponse } from "./types.js";

type TmdbSearchResult = {
    media_type?: string;
    title?: string | null;
    name?: string | null;
    original_title?: string | null;
    original_name?: string | null;
    poster_path?: string | null;
};

type TmdbSearchResponse = {
    results?: TmdbSearchResult[];
};

const MAX_SEARCHES_PER_GUIDE = 30;
const SEARCH_CONCURRENCY = 3;
const MIN_REQUEST_INTERVAL_MS = 300;
const CACHE_HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TMDB_IMAGE_BASE_URL = "https://image.tmdb.org/t/p/w500";
const posterCache = new Map<string, { posterUrl: string | null; expiresAt: number }>();

let nextRequestAt = 0;
let requestQueue = Promise.resolve();
let cooldownUntil = 0;
let cooldownMessage = "";
let loggedCooldownUntil = 0;
let loggedMissingKey = false;

const normalizeTitle = (title: string): string => title
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("hu-HU")
    .replace(/[^a-z0-9]+/g, "");

const waitForRequestSlot = (): Promise<void> => {
    const slot = requestQueue.then(async () => {
        const delay = nextRequestAt - Date.now();
        if (delay > 0) {
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
        nextRequestAt = Date.now() + MIN_REQUEST_INTERVAL_MS;
    });
    requestQueue = slot.catch(() => undefined);
    return slot;
};

const getCachedPoster = (key: string): string | null | undefined => {
    const cached = posterCache.get(key);
    if (!cached) {
        return undefined;
    }
    if (cached.expiresAt <= Date.now()) {
        posterCache.delete(key);
        return undefined;
    }
    return cached.posterUrl;
};

const searchPoster = async (title: string, apiKey: string): Promise<string | null> => {
    await waitForRequestSlot();
    const response = await axios.get<TmdbSearchResponse>("https://api.themoviedb.org/3/search/multi", {
        params: {
            api_key: apiKey,
            query: title,
            language: "hu-HU",
            include_adult: false,
        },
        timeout: 10000,
    });
    if (!Array.isArray(response.data.results)) {
        throw new Error("TMDb returned an invalid search response");
    }

    const normalizedQuery = normalizeTitle(title);
    const match = response.data.results.find((result) => {
        if (result.media_type !== "movie" && result.media_type !== "tv") {
            return false;
        }
        const exactTitle = [result.title, result.name, result.original_title, result.original_name]
            .some((candidate) => typeof candidate === "string" && normalizeTitle(candidate) === normalizedQuery);
        return exactTitle &&
            typeof result.poster_path === "string" &&
            result.poster_path.startsWith("/") &&
            !result.poster_path.startsWith("//");
    });

    return match?.poster_path
        ? `${TMDB_IMAGE_BASE_URL}${match.poster_path}`
        : null;
};

const getSearchWindow = (guide: ProgrammeGuideResponse): { start: number; end: number } => {
    const now = Date.now() / 1000;
    const start = guide.day.offset === 0
        ? Math.max(now, guide.day.start)
        : guide.day.offset < 0
            ? Math.max(guide.day.start, guide.day.end - 6 * 60 * 60)
            : guide.day.start;
    return {
        start,
        end: Math.min(start + 6 * 60 * 60, guide.day.end),
    };
};

const hasArtwork = (show: GuideShow): boolean => Boolean(show.pictureLarge || show.picture);
const isPlaceholderTitle = (title: string): boolean =>
    title.trim().toLocaleLowerCase("hu-HU") === "nincs információ";

export const addTmdbPosters = async (
    guide: ProgrammeGuideResponse,
    apiKey?: string
): Promise<ProgrammeGuideResponse> => {
    if (!apiKey) {
        if (!loggedMissingKey) {
            console.warn("TMDb programme posters are disabled; set TMDB_API_KEY to enable them.");
            loggedMissingKey = true;
        }
        return guide;
    }

    if (cooldownUntil > Date.now()) {
        if (loggedCooldownUntil !== cooldownUntil) {
            console.warn(`TMDb poster search is paused: ${cooldownMessage}`);
            loggedCooldownUntil = cooldownUntil;
        }
        return guide;
    }

    const window = getSearchWindow(guide);
    const shows = guide.channels.flatMap((channel) => channel.shows);
    const requestedTitles = new Map<string, string>();
    for (const show of shows
        .filter((item) =>
            item.title.trim() &&
            !isPlaceholderTitle(item.title) &&
            !hasArtwork(item) &&
            item.end > window.start &&
            item.start < window.end
        )
        .sort((a, b) => a.start - b.start)) {
        const key = normalizeTitle(show.title);
        if (key && getCachedPoster(key) === undefined) {
            requestedTitles.set(key, show.title);
        }
    }

    const candidates = [...requestedTitles.entries()].slice(0, MAX_SEARCHES_PER_GUIDE);
    let nextCandidate = 0;
    let failedSearches = 0;
    let fatalStatus: number | null = null;

    const searchNext = async (): Promise<void> => {
        while (nextCandidate < candidates.length && fatalStatus === null) {
            const [key, title] = candidates[nextCandidate++]!;
            try {
                const posterUrl = await searchPoster(title, apiKey);
                posterCache.set(key, {
                    posterUrl,
                    expiresAt: Date.now() + (posterUrl ? CACHE_HIT_TTL_MS : CACHE_MISS_TTL_MS),
                });
            } catch (error) {
                const status = axios.isAxiosError(error) ? error.response?.status : undefined;
                if (status === 401 || status === 403 || status === 429) {
                    fatalStatus = status;
                    cooldownUntil = Date.now() + (status === 429 ? 10 * 60 * 1000 : 60 * 60 * 1000);
                    cooldownMessage = status === 429
                        ? "TMDb rate limit reached; retrying in 10 minutes"
                        : `TMDb rejected the API key (HTTP ${status}); retrying in 1 hour`;
                    return;
                }
                failedSearches++;
            }
        }
    };

    await Promise.all(
        Array.from({ length: Math.min(SEARCH_CONCURRENCY, candidates.length) }, () => searchNext())
    );

    if (fatalStatus !== null) {
        console.warn(`TMDb poster search stopped: ${cooldownMessage}`);
    } else if (failedSearches > 0) {
        console.error(`TMDb poster lookup failed for ${failedSearches} programme title(s).`);
    }

    const posters = new Map<string, string>();
    for (const show of shows) {
        const key = normalizeTitle(show.title);
        const posterUrl = key ? getCachedPoster(key) : undefined;
        if (posterUrl) {
            posters.set(key, posterUrl);
        }
    }

    let matchedTitles = 0;
    const channels = guide.channels.map((channel) => ({
        ...channel,
        shows: channel.shows.map((show) => {
            if (hasArtwork(show)) {
                return show;
            }
            const posterUrl = posters.get(normalizeTitle(show.title));
            if (!posterUrl) {
                return show;
            }
            matchedTitles++;
            return { ...show, pictureLarge: posterUrl };
        }),
    }));

    if (matchedTitles > 0) {
        console.log(`TMDb added posters to ${matchedTitles} programme(s).`);
    }
    return { ...guide, channels };
};
