export type ChannelResponse = {
    id: number;
    name: string;
    logo: string | null;
    type: string;
}

export type ChannelListResponse = {
    serverTime: string | number;
    channels: ChannelResponse[];
}

export type PlaybackResponse = {
    playbackId: string;
    streamUrl: string;
    profiles: Array<{
        bandwidth: number;
        resolution: string | null;
    }>;
}