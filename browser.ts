import puppeteer from "puppeteer";
import { Browser } from "puppeteer";
import ENV from "./env.js";
import textSimilarity from "text-similarity-node";
import { ChannelListResponse } from "./types.js";
import { readFileSync, writeFileSync } from "fs";
import { normalizeChannelName } from "./utils.js";

let browserInstance: Browser | null = null;
let sessionID = "";
let currentChannel = ""
let channelPaths: Record<string, string> = {};

export const readChannelPathsFromCache = () => {
    try {
        const data = JSON.parse(readFileSync('channel-paths.cache.json', 'utf-8'));
        if (data.expires && new Date(data.expires) > new Date()) {
            channelPaths = data.channelPaths;
            console.log('Channel paths loaded from cache.');
        } else {
            console.warn('Cache file is expired. Channel paths will be built anew.');
        }
    } catch (error) {
        console.warn('No cache file found or error reading cache. Channel paths will be built anew.');
    }
}

export const writeChannelPathsToCache = () => {
    const data = {
        expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), // Cache expires in 24 hours
        channelPaths: channelPaths
    };
    writeFileSync('channel-paths.cache.json', JSON.stringify(data, null, 2), 'utf-8');
    console.log('Channel paths written to cache.');
}

export const getBrowser = async () => {
    if (!browserInstance) {
        browserInstance = await puppeteer.launch({
            headless: ENV.HEADLESS,
            args: ["--no-sandbox", "--disable-setuid-sandbox", "--mute-audio"],
        });
    }
    return browserInstance;
};

export const getCurrentChannel = () => {
    return currentChannel;
}

export const getSessionID = () => {
    return sessionID;
}

export const getChannelPaths = async () => {
    if (Object.keys(channelPaths).length === 0) {
        readChannelPathsFromCache();
    }
    if (Object.keys(channelPaths).length === 0) {
        channelPaths = await buildChannelPaths();
    }
    return channelPaths;
}

export const navigateToPage = async (url: string) => {
    const browser = await getBrowser();
    const page = await browser.pages().then(pages => pages[0] || browser.newPage());
    await page.goto(url, { waitUntil: "networkidle2" });
    return page;
};

export const buildEPGPairs = async () => {
    const channelList = Object.values((await getChannelList()).channels);
    const browser = await getBrowser();
    const page = await browser.newPage();

    try {
        await page.goto(`https://musor.tv/`, { waitUntil: "networkidle2", timeout: 30000 });
        const channelsLinks = await page.$$('a.channel_list_flow_entry');

        const epgPairs = await Promise.all(channelList.map(async (channel) => {
            let bestMatch = { url: "", similarity: 0, linkName: "" };

            for (const link of channelsLinks) {
                let linkName = await link.evaluate((el: Element) => (el as HTMLElement).innerText?.trim() || "");
                const similarity = textSimilarity.similarity.levenshtein(
                    normalizeChannelName(linkName).toLowerCase(),
                    normalizeChannelName(channel.name).toLowerCase()
                );

                if (similarity > bestMatch.similarity) { // Only consider matches with similarity above 0.7
                    const url = await link.evaluate((el: Element) => el.getAttribute('href') || "");
                    bestMatch = { url, similarity, linkName };
                }
            }

            return { channelName: channel.name, epgUrl: `https://musor.tv${bestMatch.url.replace("mai", "heti")}`, similarity: bestMatch.similarity, epgTitle: bestMatch.linkName };
        }));

        return epgPairs.filter(pair => pair.similarity > 0.51); // Filter out pairs with low similarity
    } finally {
        await page.close();
    }
}

export const buildEPG = async () => {
    const epgPairs = await buildEPGPairs();
    return epgPairs
}

export const loginToMobilTV = async () => {
    let page = await navigateToPage(ENV.URL);
    const userInput = await page.$('input#user');
    const passwordInput = await page.$('input#pass');

    if (userInput && passwordInput) {
        await userInput.type(ENV.TARRUSER || "");
        await passwordInput.type(ENV.TARRPASS || "");
        await Promise.all([
            page.click('button#login'),
            page.waitForNavigation({ waitUntil: "networkidle2" }),
        ]);
    }

    page = await navigateToPage(`${ENV.URL}${ENV.BRODCASTPAGE}`);

    page.on('request', (request) => {
        const url = request.url();
        if (url.includes('sessionId')) {
            const urlObj = new URL(url);
            if (urlObj.pathname !== currentChannel && urlObj.pathname.endsWith('.m3u8')) {
                currentChannel = urlObj.pathname;
                console.log(`Current channel updated: ${currentChannel}`);
            }
            const urlParams = urlObj.searchParams;
            if (urlParams.get('sessionId') !== sessionID) {
                sessionID = urlParams.get('sessionId') || "";
                console.log(`Session ID updated: ${sessionID}`);
            }
        }
    })
}

export const getChannelList = async () => {
    const page = await getBrowser().then(browser => browser.newPage());
    await page.goto(`${ENV.URL}${ENV.CHANNELLIST}`, { waitUntil: "networkidle2" });
    const channelList = await page.evaluate(() => {
        return JSON.parse(document.body.innerText);
    });
    await page.close();
    return channelList as ChannelListResponse;
}

export const logout = async () => {
    if (!browserInstance) return;

    console.log('Logging out from browser...');
    const page = await browserInstance.newPage();
    const logoutUrl = `${ENV.URL}${ENV.LOGOUTPAGE}`;
    const logoutTimeoutMs = 5000;

    try {
        await Promise.race([
            page.goto(logoutUrl, {
                waitUntil: 'domcontentloaded',
                timeout: logoutTimeoutMs,
            }),
            new Promise((_, reject) => {
                setTimeout(() => reject(new Error(`Logout timed out after ${logoutTimeoutMs}ms`)), logoutTimeoutMs + 1000);
            }),
        ]);
        console.log('Logout page loaded.');
    } finally {
        await page.close().catch((error) => {
            console.error('Error closing logout page:', error);
        });
    }
};

export const buildChannelPaths = async () => {
    const channelsResp: Record<string, any> = {};
    const page = await navigateToPage(`${ENV.URL}${ENV.BRODCASTPAGE}`)
    const channelButtons = await page.$$('button.channel');
    console.log(channelButtons.length, "channel buttons found");
    let i = 0;
    for (const button of channelButtons) {
        await button.evaluate(btn => (btn as HTMLElement).click());
        await page.waitForRequest(request => request.url().includes('sessionId'));
        const chKey = await button.$('img')!.then(img => img!.evaluate(el => el.getAttribute('alt')) || '') || "";
        channelsResp[chKey] = await getCurrentChannel();
        i++;
        console.log(`Channel ${chKey} has current channel path: ${channelsResp[chKey]}, ${i}/${channelButtons.length}`);
    }
    channelPaths = channelsResp;
    writeChannelPathsToCache();
    return channelsResp;
}

export const closeBrowser = async () => {
    if (browserInstance) {
        console.log('Closing browser...');
        try {
            await logout();
        } catch (error) {
            console.error('Logout failed during shutdown:', error);
        }
        console.log('Logout complete. Closing browser instance...');
        await browserInstance.close();
        browserInstance = null;
        console.log('Browser instance closed.');
    } else {
        console.log('No browser instance to close.');
    }
};