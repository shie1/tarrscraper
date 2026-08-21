import { readFileSync, writeFileSync } from 'fs';

const chExtras = readFileSync('channel-extras.json', 'utf-8');
const channelExtras: Record<string, { category: string, epg?: string, rename?: string }> = JSON.parse(chExtras);

export const normalizeChannelName = (channelName: string): string => {
    return channelName.replace(/\s*(?:\(\s*hd\s*\)|\bhd)\s*$/i, '').trim();
}

export const channelNameToId = (channelName: string): string => {
    channelName = normalizeChannelName(channelName).toLowerCase().replace(/\s+/gi, '_').replace(/[^a-z0-9_]/gi, '');
    return channelName;
}

export class M3U8PlaylistEntry {
    private channelName: string;
    private channelShortName: string;
    private logoUrl: string;
    private streamUrl: string;
    private groupTitle: string = "Other";

    constructor(channelName: string, channelShortName: string, logoUrl: string, streamUrl: string, groupTitle?: string) {
        this.channelName = channelName;
        this.channelShortName = channelShortName;
        this.logoUrl = logoUrl;
        this.streamUrl = streamUrl;
        if (groupTitle) {
            this.groupTitle = groupTitle;
        }
    }

    public toString(): string {
        return `#EXTINF:-1 tvg-id="${this.channelShortName}" tvg-name="${this.channelName}" tvg-logo="${this.logoUrl}" group-title="${this.groupTitle}",${this.channelName}\n${this.streamUrl}`;
    }
}

export class M3U8Playlist {
    private entries: M3U8PlaylistEntry[] = [];

    public addEntry(channelName: string, channelShortName: string, logoUrl: string, streamUrl: string, groupTitle?: string): void {
        const entry = new M3U8PlaylistEntry(channelName, channelShortName, logoUrl, streamUrl, groupTitle);
        this.entries.push(entry);
    }

    public toString(): string {
        return `#EXTM3U\n#EXT-X-VERSION:3\n${this.entries.map(entry => entry.toString()).join('\n')}`;
    }
}

export const getChannelCategory = (channelName: string): string | undefined => {
    if (channelExtras[channelName] && channelExtras[channelName].category) {
        return channelExtras[channelName].category;
    }
}

export const getChannelEPG = (channelName: string): string | undefined => {
    if (channelExtras[channelName] && channelExtras[channelName].epg) {
        return channelExtras[channelName].epg;
    }
}

export const renameChannel = (channelName: string): string => {
    if (channelExtras[channelName] && channelExtras[channelName].rename) {
        return channelExtras[channelName].rename;
    }
    return channelName;
}