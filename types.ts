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

export type GuideShow = {
    id: number;
    title: string;
    start: number;
    end: number;
    picture: string | null;
    pictureLarge: string | null;
    description: string | null;
    ageLimit: number | null;
    catchUp: boolean;
}

export type GuideChannel = {
    id: number;
    shows: GuideShow[];
}

export type ProgrammeGuideResponse = {
    serverTime: number;
    day: {
        offset: number;
        date: string;
        start: number;
        end: number;
    };
    dayRange: {
        min: number;
        max: number;
    };
    channels: GuideChannel[];
}