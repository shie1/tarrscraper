import express from 'express';
import ENV from './env.js';
import { closeBrowser, getBrowser, getChannelList, getChannelPaths, getSessionID, loginToMobilTV, navigateToPage } from './browser.js';
import { getChannelCategory, getChannelEPG, M3U8Playlist, renameChannel } from './utils.js';
import axios from 'axios';
import cors from 'cors';

const app = express();

app.use(cors()); // Enable CORS for all routes

const PORT = ENV.PORT;

const main = async () => {
    await getBrowser(); // Ensure the browser is created before starting the server
    await loginToMobilTV(); // Call the login function to log in to the website
    await getChannelPaths(); // Call the function to build channel paths if needed

    app.get('/', (req, res) => {
        res.send('Hello, World!');
    });

    app.get('/channels', async (req, res) => {
        try {
            const channelList = await getChannelList();
            const channelPaths = await getChannelPaths();
            let resp = []
            for (const [channelId, channel] of Object.entries(channelList.channels)) {
                resp.push({
                    name: channel.name,
                    stream: `${ENV.STREAMORIGIN}${channelPaths[channel.name]}?sessionId=${getSessionID()}&username=${ENV.TARRUSER}`,
                    logo: channel.logo,
                    hash: channel.hash,
                    showtimes: channel.showtimes
                });
            }
            res.json(resp);
        } catch (error) {
            console.error('Error fetching channel list:', error);
            res.status(500).send('Error fetching channel list');
        }
    });

    app.get("/tv.m3u8", async (req, res) => {
        navigateToPage(`${ENV.URL}${ENV.BRODCASTPAGE}`); // Ensure the page is navigated to the broadcast page to capture the latest session ID
        const pl = new M3U8Playlist();
        try {
            const channelList = await getChannelList();
            for (const [channelId, channel] of Object.entries(channelList.channels)) {
                const streamUrl = `${ENV.HOST}/watch/${encodeURIComponent(channel.name)}`;
                const groupTitle = getChannelCategory(channel.name);
                const epg = getChannelEPG(channel.name);
                pl.addEntry(renameChannel(channel.name), epg || channel.name, channel.logo, streamUrl, groupTitle);
            }
        } catch (error) {
            console.error('Error generating M3U8 playlist:', error);
            res.status(500).send('Error generating M3U8 playlist');
        }
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.send(pl.toString());
    });

    app.get('/watch/:channel', async (req, res) => {
        const channelName = req.params.channel;

        if (!channelName) {
            return res.status(400).send('Channel name is required');
        }

        const channelPaths = await getChannelPaths();
        const channelPath = channelPaths[channelName];

        if (!channelPath) {
            return res.status(404).send('Channel not found');
        }

        const streamUrl = `${ENV.STREAMORIGIN}${channelPath}?sessionId=${getSessionID()}&username=${ENV.TARRUSER}`;
        console.log(`\n[TARR KÉRÉS] Indítás: ${channelName} -> ${streamUrl}`);

        try {
            // Álcázzuk a kérést egy normál Chrome böngészőnek
            const response = await axios.get(streamUrl, {
                responseType: 'text',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                    'Accept': '*/*'
                }
            });

            // Debug: Írjuk ki a konzolra az első 50 karaktert a Tarr válaszából!
            // Ebből azonnal kiderül, ha hibaoldalt kapunk a lejátszási lista helyett.
            const preview = response.data.substring(0, 50).replace(/\n/g, ' ');
            console.log(`[TARR VÁLASZ] Első 50 karakter: ${preview}`);

            // Újraírás abszolút URL-ekké
            const upstreamBaseUrl = new URL(streamUrl);
            const rewrittenPlaylist = response.data.split('\n').map((line: string) => {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('#')) return line;
                try {
                    return new URL(trimmed, upstreamBaseUrl).toString();
                } catch (e) {
                    return line;
                }
            }).join('\n');

            // M3U8 szabványos fejléc beállítása
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            res.status(200).send(rewrittenPlaylist);

        } catch (error) {
            console.error('[EXPRESS HIBA] Nem sikerült lekérni a listát:', error);
            if (typeof error === 'object' && (error as any).response) {
                console.error(`[EXPRESS HIBA] A Tarr szerver válaszkódja: ${(error as any).response.status}`);
            }
            // Ha hiba van, küldünk egy szándékos HTTP 500-at, így az FFmpeg tudja, hogy hálózat hiba van
            res.status(500).send('Upstream hiba');
        }
    });

    app.get('/epg.xml', async (req, res) => {
        // return this https://www.open-epg.com/files/hungary1.xml
        const response = await axios.get('https://www.open-epg.com/files/hungary1.xml');
        res.setHeader('Content-Type', 'application/xml');
        res.send(response.data);
    })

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