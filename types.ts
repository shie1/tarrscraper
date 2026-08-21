export type TimeStamp = {
    timestamp: number;
    string: string;
}

export type ShowTime = {
    id: number;
    length: number;
    start: TimeStamp;
    end: TimeStamp;
    title: string;
    titleShortened: string;
}

export type ChannelResponse = {
    name: string;
    logo: string;
    showtimes: {
        current: ShowTime;
        next: ShowTime;
    }
    hash: string;
}

export type ChannelListResponse = {
    channels: {
        [key: string]: ChannelResponse;
    }
}