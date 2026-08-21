import { config } from "dotenv";

config({ quiet: true });

const ENV = {
    PORT: process.env.PORT || 8080,
    HEADLESS: process.env.HEADLESS !== "false",
    URL: (process.env.URL || "https://www.tarrmobiltv.hu/").replace(/\/$/, ""), // remove trailing slash if present
    STREAMORIGIN: (process.env.STREAMORIGIN || "https://origin1.mobiltv.tarr.hu/").replace(/\/$/, ""), // remove trailing slash if present
    TARRUSER: process.env.TARRUSER,
    TARRPASS: process.env.TARRPASS,
    CHANNELLIST: process.env.CHANNELLIST || "/ajax/broadcast/getchannellist/",
    BRODCASTPAGE: process.env.BRODCASTPAGE || "/broadcast",
    LOGOUTPAGE: process.env.LOGOUTPAGE || "/logout",
    HOST: process.env.HOST || `http://localhost:${process.env.PORT || 8080}`,
};

let errorCount = 0;

for (const [key, value] of Object.entries(ENV)) {
    if (value === undefined) {
        console.error(`Error: Environment variable ${key} is not set.`);
        errorCount++;
    }
}

if (errorCount > 0) {
    process.exit(1);
}

export default ENV;