import { config } from "dotenv";

config({ quiet: true });

const parsedPort = Number(process.env.PORT || 8080);
if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error('PORT must be a valid TCP port');
}

const ENV = {
    PORT: parsedPort,
    HEADLESS: process.env.HEADLESS !== "false",
    URL: (process.env.URL || "https://www.tarrmobiltv.hu/").replace(/\/$/, ""), // remove trailing slash if present
    TARRUSER: process.env.TARRUSER,
    TARRPASS: process.env.TARRPASS,
    TMDB_API_KEY: process.env.TMDB_API_KEY?.trim() || undefined,
    HOST: (process.env.HOST || `http://localhost:${process.env.PORT || 8080}`).replace(/\/$/, ""),
    DATA_DIR: process.env.DATA_DIR?.trim() || "./data",
};

const requiredVariables = ['TARRUSER', 'TARRPASS'] as const;
for (const key of requiredVariables) {
    if (!process.env[key]?.trim()) {
        throw new Error(`Required environment variable ${key} is not set`);
    }
}

export default ENV;