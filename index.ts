import express from 'express';
import ENV from './env.js';
import { closeBrowser, getBrowser, getChannelList, getChannelPaths, getSessionID, loginToMobilTV, navigateToPage } from './browser.js';
import { getChannelCategory, getChannelEPG, M3U8Playlist, renameChannel } from './utils.js';
import axios from 'axios';
import cors from 'cors';
import { XMLParser } from 'fast-xml-parser';
import XMLBuilder from 'fast-xml-builder';
import { readFileSync, writeFileSync } from "fs";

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
        // check in folder if hungary1-yyyy-mm-dd.xml exists, if not download it and save it
        const today = new Date();
        const dateString = today.toISOString().split('T')[0]; // YYYY-MM-DD
        const filename = `hungary1-${dateString}.xml`;

        let loadedData: string

        try {
            // Check if the file exists
            const fileData = readFileSync(filename, 'utf-8');
            loadedData = fileData;
            console.log(`Loaded local EPG file for today (${filename}).`);
        } catch (err) {
            console.error(`Error reading local EPG file: ${err}`);
            // If the file doesn't exist, download it
            console.warn(`No local EPG file found for today (${filename}). Downloading...`);
            const response = await axios.get('https://www.open-epg.com/files/hungary1.xml');
            loadedData = response.data;
            // Save the downloaded file
            writeFileSync(filename, response.data, 'utf-8');
            console.log(`EPG file saved as ${filename}`);
        }

        // Parse the XML and modify the image URLs

        const parser = new XMLParser({
            ignoreAttributes: false,
            preserveOrder: true,
        });
        let xml = parser.parse(loadedData);
        if (req.query.d == '1') {
            res.send(xml);
            return;
        }
        xml = [xml[0], {
            tv: [
                ...(xml[1].tv.filter((item: any) => item.channel)),
                ...(xml[1].tv.filter((item: any) => item.programme).map((x: any) => ({
                    "programme": [
                        {
                            title: [
                                {
                                    "#text": x.programme[0]["title"][0]["#text"],
                                }
                            ]
                        },
                        {
                            desc: [
                                {
                                    "#text": x.programme[1]["desc"][0]["#text"],
                                }
                            ]
                        },
                        // {
                        //     icon: [],
                        //     ":@": {
                        //         "@_src": `${ENV.HOST}/program/image/${encodeURIComponent(x.programme[0]["title"][0]["#text"])}.jpg`
                        //     }
                        // },
                        (x.programme.filter((p: any) => p["episode-num"]).length > 0 ? {
                            "episode-num": [
                                {
                                    "#text": x.programme.filter((p: any) => p["episode-num"])[0]["episode-num"][0]["#text"],
                                }
                            ],
                            ":@": {
                                "@_system": "xmltv_ns"
                            }
                        } : {}),
                    ],
                    ":@": x[":@"]
                })))
            ],
            ':@': {
                '@_generator-info-name': 'Processed by Open-EPG Visual Processor v1.0',
                '@_generator-info-url': 'https://www.open-epg.com'
            }
        }]
        const builder = new XMLBuilder({
            format: true,
            suppressEmptyNode: true,
            ignoreAttributes: false,
            preserveOrder: true,

        });
        const newXml = builder.build(xml);

        res.setHeader('Content-Type', 'application/xml');
        res.send(newXml);
    })

    app.get("/program/image/:search", async (req, res) => {
        // https://api.tvmaze.com/singlesearch/shows?q=Kalandra%20Fel!
        const search = req.params.search.replace(/\.jpg$/i, '').replace(/\.jpeg$/i, '').replace(/\.png$/i, '');
        if (!search) {
            return res.status(400).send('Search term is required');
        }

        try {
            const response = await axios.get(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(search as string)}`);
            if (response.data && response.data.image && response.data.image.original) {
                res.header('Content-Type', 'image/jpeg');
                res.send(await axios.get(response.data.image.original, { responseType: 'arraybuffer' }).then(r => r.data));
            } else {
                res.status(404).send('Image not found');
            }
        } catch (error) {
            console.error('Error fetching image from TVMaze:', error);
            res.status(500).send('Error fetching image');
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