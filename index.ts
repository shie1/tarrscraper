import express from 'express';
import ENV from './env.js';
import { closeBrowser, getBrowser, getChannelList, getProgrammeGuide, invalidateLivePlayback, loginToMobilTV, startLivePlayback } from './browser.js';
import { getChannelCategory, M3U8Playlist, renameChannel } from './utils.js';
import axios from 'axios';
import cors from 'cors';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { buildXmltv } from './xmltv.js';
import { addTmdbPosters } from './tmdb.js';

const app = express();
const xmltvBuilds = new Map<string, Promise<string>>();
const xmltvFailureCooldowns = new Map<string, number>();
const XMLTV_CACHE_TTL_MS = 60 * 60 * 1000;
mkdirSync(ENV.DATA_DIR, { recursive: true });

app.use(cors()); // Enable CORS for all routes

const PORT = ENV.PORT;

const getHungaryDate = (): string => new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Budapest',
}).format(new Date());

const getXmltvForDay = async (day: number): Promise<string> => {
    const date = getHungaryDate();
    const cacheKey = `${date}:${day}`;
    const cacheFileName = `xmltv-${date}-day-${day}${ENV.TMDB_API_KEY ? '-tmdb' : ''}.xml`;
    const cacheFile = join(ENV.DATA_DIR, cacheFileName);
    if (!ENV.TMDB_API_KEY && !existsSync(cacheFile) && existsSync(cacheFileName)) {
        copyFileSync(cacheFileName, cacheFile);
    }
    const hasCachedFile = existsSync(cacheFile);
    if (existsSync(cacheFile)) {
        const cachedXml = readFileSync(cacheFile, 'utf-8');
        const cacheAge = Date.now() - statSync(cacheFile).mtimeMs;
        const hasProgrammeEntries = /<programme(?:\s|>)/.test(cachedXml);
        if (hasProgrammeEntries && cacheAge < XMLTV_CACHE_TTL_MS) {
            return cachedXml;
        }
    }

    const cooldownUntil = xmltvFailureCooldowns.get(cacheKey);
    if (cooldownUntil && cooldownUntil > Date.now() && !hasCachedFile) {
        throw new Error('Tarr XMLTV refresh is in cooldown after an upstream error');
    }
    if (cooldownUntil) {
        xmltvFailureCooldowns.delete(cacheKey);
    }

    const inProgress = xmltvBuilds.get(cacheKey);
    if (inProgress) {
        return inProgress;
    }

    const build = (async () => {
        const { channelList, guide } = await getProgrammeGuide(day);
        const guideWithPosters = await addTmdbPosters(guide, ENV.TMDB_API_KEY);
        const xml = buildXmltv(channelList, guideWithPosters);
        const temporaryFile = `${cacheFile}.tmp`;
        writeFileSync(temporaryFile, xml, 'utf-8');
        renameSync(temporaryFile, cacheFile);

        const oldestAllowed = Date.now() - 14 * 24 * 60 * 60 * 1000;
        for (const file of readdirSync(ENV.DATA_DIR)) {
            const cachedDate = /^xmltv-(\d{4}-\d{2}-\d{2})-day--?\d+(?:-tmdb)?\.xml$/.exec(file)?.[1];
            if (cachedDate && Date.parse(`${cachedDate}T00:00:00Z`) < oldestAllowed) {
                unlinkSync(join(ENV.DATA_DIR, file));
            }
        }
        return xml;
    })();
    xmltvBuilds.set(cacheKey, build);

    try {
        return await build;
    } catch (error) {
        if (!(error instanceof RangeError)) {
            if (existsSync(cacheFile)) {
                console.error('Using stale Tarr XMLTV cache after an upstream error:', error);
                return readFileSync(cacheFile, 'utf-8');
            }
            xmltvFailureCooldowns.set(cacheKey, Date.now() + 30 * 60 * 1000);
            console.error('Could not refresh the daily Tarr XMLTV cache:', error);
        }
        throw error;
    } finally {
        xmltvBuilds.delete(cacheKey);
    }
};

const main = async () => {
    await getBrowser(); // Ensure the browser is created before starting the server
    await loginToMobilTV(); // Call the login function to log in to the website

    app.get('/', (req, res) => {
        res.send('Hello, World!');
    });

    app.get('/channels', async (req, res) => {
        try {
            const channelList = await getChannelList();
            const response = channelList.channels.map((channel) => ({
                    id: channel.id,
                    name: channel.name,
                    stream: `${ENV.HOST}/watch/${channel.id}`,
                    logo: channel.logo,
                }));
            res.json(response);
        } catch (error) {
            console.error('Error fetching channel list:', error);
            res.status(500).send('Error fetching channel list');
        }
    });

    app.get("/tv.m3u8", async (req, res) => {
        const pl = new M3U8Playlist();
        try {
            const channelList = await getChannelList();
            for (const channel of channelList.channels) {
                const streamUrl = `${ENV.HOST}/watch/${channel.id}`;
                const groupTitle = getChannelCategory(channel.name);
                pl.addEntry(renameChannel(channel.name), String(channel.id), channel.logo ?? '', streamUrl, groupTitle);
            }
        } catch (error) {
            console.error('Error generating M3U8 playlist:', error);
            return res.status(500).send('Error generating M3U8 playlist');
        }
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.send(pl.toString());
    });

    app.get('/epg.xml', async (req, res) => {
        const dayParam = req.query.day;
        if (dayParam !== undefined && (typeof dayParam !== 'string' || !/^-?\d+$/.test(dayParam))) {
            return res.status(400).send('The day query must be an integer offset');
        }
        const day = dayParam === undefined ? 0 : Number(dayParam);
        if (!Number.isSafeInteger(day) || day < -7 || day > 6) {
            return res.status(400).send('The day offset must be between -7 and 6');
        }

        try {
            const xml = await getXmltvForDay(day);
            res.setHeader('Content-Type', 'application/xml; charset=utf-8');
            res.setHeader('Cache-Control', 'private, max-age=3600');
            res.status(200).send(xml);
        } catch (error) {
            if (error instanceof RangeError) {
                return res.status(400).send(error.message);
            }
            const date = getHungaryDate();
            const retryAt = xmltvFailureCooldowns.get(`${date}:${day}`);
            if (retryAt && retryAt > Date.now()) {
                res.setHeader('Retry-After', String(Math.ceil((retryAt - Date.now()) / 1000)));
                return res.status(503).send('Tarr XMLTV refresh is temporarily paused after an upstream error');
            }
            console.error('Error generating Tarr XMLTV guide:', error);
            res.status(502).send('Error generating XMLTV guide');
        }
    });

    app.get('/watch/:channel', async (req, res) => {
        const channelId = Number(req.params.channel);
        if (!Number.isSafeInteger(channelId) || channelId <= 0) {
            return res.status(400).send('A valid channel ID is required');
        }

        try {
            const playback = await startLivePlayback(channelId);
            const response = await axios.get(playback.streamUrl, {
                responseType: 'text',
                timeout: 30000,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                    'Accept': '*/*'
                }
            });

            const upstreamBaseUrl = new URL(playback.streamUrl);
            const rewrittenPlaylist = String(response.data).split(/\r?\n/).map((line: string) => {
                const trimmed = line.trim();
                if (!trimmed) return line;

                if (trimmed.startsWith('#')) {
                    return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
                        return `URI="${new URL(uri, upstreamBaseUrl).toString()}"`;
                    });
                }

                return new URL(trimmed, upstreamBaseUrl).toString();
            }).join('\n');

            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            res.status(200).send(rewrittenPlaylist);

        } catch (error) {
            if (axios.isAxiosError(error) && [401, 403, 404].includes(error.response?.status ?? 0)) {
                invalidateLivePlayback(channelId);
            }
            console.error(`Could not fetch Tarr stream playlist for channel ${channelId}:`, error);
            const status = axios.isAxiosError(error) && error.response?.status
                ? error.response.status
                : 502;
            res.status(status).send('Could not fetch Tarr stream playlist');
        }
    });

    app.get("/health", (req, res) => {
        res.status(200).send("OK");
    });

    app.listen(PORT, () => {
        console.log(`Server is running on port ${PORT}`);
    });
}

main().catch((err) => {
    console.error('Error starting the server:', err);
});

["SIGINT", "SIGTERM"].forEach(signal => {
    process.on(signal, async () => {
        console.log(`Received ${signal}. Closing browser and exiting...`);
        await closeBrowser();
        process.exit(0);
    });
});