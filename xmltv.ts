import type { ChannelListResponse, ProgrammeGuideResponse } from "./types.js";

const escapeXml = (value: string): string => value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const isMissingProgrammeInfo = (title: string): boolean =>
    title.trim().toLocaleLowerCase("hu-HU") === "nincs információ";

const formatXmltvTimestamp = (unixSeconds: number): string => {
    const date = new Date(unixSeconds * 1000);
    if (!Number.isFinite(unixSeconds) || Number.isNaN(date.getTime())) {
        throw new Error("Tarr guide contains an invalid programme timestamp");
    }
    const pad = (value: number) => String(value).padStart(2, "0");
    const year = String(date.getUTCFullYear()).padStart(4, "0");
    return `${year}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())} +0000`;
};

export const buildXmltv = (
    channelList: ChannelListResponse,
    guide: ProgrammeGuideResponse
): string => {
    const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<tv generator-info-name="Tarr MobilTV XMLTV">',
    ];

    for (const channel of channelList.channels) {
        const id = String(channel.id);
        xml.push(`  <channel id="${escapeXml(id)}">`);
        xml.push(`    <display-name lang="hu">${escapeXml(channel.name)}</display-name>`);
        if (channel.logo) {
            xml.push(`    <icon src="${escapeXml(channel.logo)}"/>`);
        }
        xml.push("  </channel>");
    }

    const channelNames = new Map(
        channelList.channels.map((channel) => [channel.id, channel.name])
    );
    const programmes = guide.channels.flatMap((channel) =>
        channel.shows
            .filter((show) =>
                show.title &&
                !isMissingProgrammeInfo(show.title) &&
                Number.isFinite(show.start) &&
                Number.isFinite(show.end) &&
                show.end > show.start
            )
            .map((show) => ({ channelId: channel.id, show }))
    ).sort((a, b) => a.show.start - b.show.start);

    for (const { channelId, show } of programmes) {
        if (!channelNames.has(channelId)) {
            continue;
        }
        xml.push(
            `  <programme start="${formatXmltvTimestamp(show.start)}" stop="${formatXmltvTimestamp(show.end)}" channel="${escapeXml(String(channelId))}">`
        );
        xml.push(`    <title lang="hu">${escapeXml(show.title)}</title>`);
        if (show.description) {
            xml.push(`    <desc lang="hu">${escapeXml(show.description)}</desc>`);
        }
        const image = show.pictureLarge || show.picture;
        if (image) {
            xml.push(`    <icon src="${escapeXml(image)}"/>`);
        }
        if (typeof show.ageLimit === "number" && Number.isFinite(show.ageLimit) && show.ageLimit > 0) {
            xml.push(`    <rating system="HU"><value>${escapeXml(String(show.ageLimit))}</value></rating>`);
        }
        xml.push("  </programme>");
    }

    xml.push("</tv>");
    return `${xml.join("\n")}\n`;
};
