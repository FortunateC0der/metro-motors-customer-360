
const fs = require("fs");
const path = require("path");

const {
    getDataCloudAccessToken
} = require("./salesforce-auth");

// ------------------------------------
// CONFIGURATION
// ------------------------------------

const OUTPUT_FILE = path.resolve(
    __dirname,
    "../../generated-data/website/sample-website-events.json"
);

const REQUIRED_FIELDS = [
    "event_id",
    "event_timestamp",
    "device_id",
    "session_id",
    "email",
    "event_type",
    "model",
    "vin",
    "dealership_code"
];

// ------------------------------------
// STEP 1: LOAD GENERATED EVENTS
// ------------------------------------

function loadWebsiteEvents() {
    if (!fs.existsSync(OUTPUT_FILE)) {
        throw new Error(
            "Website events not found. Run generate-website-events.js first."
        );
    }

    const payload = JSON.parse(
        fs.readFileSync(OUTPUT_FILE, "utf8")
    );

    if (!Array.isArray(payload.data) || payload.data.length === 0) {
        throw new Error(
            "The website event payload is empty or invalid."
        );
    }

    return payload.data;
}

// ------------------------------------
// STEP 2: VALIDATE AND NORMALIZE EVENTS
// ------------------------------------

function normalizeEvents(events) {
    return events.map((event, index) => {
        const normalizedEvent = {};

        for (const field of REQUIRED_FIELDS) {
            if (!(field in event)) {
                throw new Error(
                    `Record ${index + 1} is missing field: ${field}`
                );
            }

            // Convert null or undefined values to empty strings.
            // This keeps every expected schema field present.
            normalizedEvent[field] =
                event[field] === null || event[field] === undefined
                    ? ""
                    : event[field];
        }

        return normalizedEvent;
    });
}

// ------------------------------------
// STEP 3: SEND EVENTS TO DATA 360
// ------------------------------------

async function sendEvents(mode) {

    if (!["test", "send"].includes(mode)) {
        throw new Error(
            "Usage: node send-website-events.js test|send [--all]"
        );
    }

    // Load and prepare events
    const allEvents = loadWebsiteEvents();
    const normalizedEvents = normalizeEvents(allEvents);

    // Default: send only five events.
    // Use --all to send every generated event.
    const sendAll = process.argv.includes("--all");

    const eventsToSend = sendAll
        ? normalizedEvents
        : normalizedEvents.slice(0, 5);

    if (eventsToSend.length === 0) {
        throw new Error("No events available to send.");
    }

    // ------------------------------------
    // STEP 4: AUTHENTICATE WITH DATA 360
    // ------------------------------------

    const token = await getDataCloudAccessToken();

    if (!token.access_token || !token.instance_url) {
        throw new Error(
            "Invalid Data 360 token response."
        );
    }

    // ------------------------------------
    // STEP 5: READ INGESTION CONFIGURATION
    // ------------------------------------

    const connector = process.env.SF_INGEST_CONNECTOR;
    const objectName = process.env.SF_INGEST_OBJECT;

    if (!connector || !objectName) {
        throw new Error(
            "Missing SF_INGEST_CONNECTOR or SF_INGEST_OBJECT in .env"
        );
    }

    // ------------------------------------
    // STEP 6: BUILD DATA 360 API URL
    // ------------------------------------

    // Salesforce may return the hostname without https://.
    const baseUrl = (
        token.instance_url.startsWith("http")
            ? token.instance_url
            : `https://${token.instance_url}`
    ).replace(/\/$/, "");

    const endpoint =
        `${baseUrl}/api/v1/ingest/sources/` +
        `${encodeURIComponent(connector)}/` +
        `${encodeURIComponent(objectName)}`;

    // TEST mode validates the payload.
    // SEND mode submits events to the ingestion endpoint.
    const requestUrl = mode === "test"
        ? `${endpoint}/actions/test`
        : endpoint;

    // ------------------------------------
    // STEP 7: PREPARE PAYLOAD
    // ------------------------------------

    const payload = {
        data: eventsToSend
    };

    const payloadJson = JSON.stringify(payload);

    const payloadSize = Buffer.byteLength(
        payloadJson,
        "utf8"
    );

    // ------------------------------------
    // STEP 8: DISPLAY REQUEST SUMMARY
    // ------------------------------------

    console.log("------------------------------------");
    console.log("METRO MOTORS WEBSITE EVENT SENDER");
    console.log("------------------------------------");

    console.log(`Mode: ${mode.toUpperCase()}`);
    console.log(`Connector: ${connector}`);
    console.log(`Object: ${objectName}`);
    console.log(`Events selected: ${eventsToSend.length}`);
    console.log(`Payload size: ${payloadSize} bytes`);
    console.log(`Data 360 API Host: ${baseUrl}`);
    console.log(`Ingestion Endpoint: ${requestUrl}`);

    if (payloadSize > 200 * 1024) {
        throw new Error(
            "Payload exceeds the 200 KB streaming limit."
        );
    }

    // ------------------------------------
    // STEP 9: SUBMIT HTTP REQUEST
    // ------------------------------------

    const response = await fetch(requestUrl, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${token.access_token}`,
            "Content-Type": "application/json"
        },
        body: payloadJson
    });

    // Read the API response
    const responseText = await response.text();

    let responseBody;

    try {
        responseBody = responseText
            ? JSON.parse(responseText)
            : null;
    } catch {
        responseBody = responseText;
    }

    console.log("------------------------------------");
    console.log(`HTTP Status: ${response.status}`);

    // ------------------------------------
    // STEP 10: HANDLE API RESPONSE
    // ------------------------------------

    if (!response.ok) {
        console.error("Ingestion request failed:");
        console.error(responseBody);

        throw new Error(
            "Website event ingestion was unsuccessful."
        );
    }

    if (mode === "test") {
        console.log(
            "Website event validation request succeeded."
        );
    } else {
        console.log(
            "Website events accepted by Data 360."
        );

        if (response.status !== 202) {
            console.warn(
                "The request succeeded, but HTTP 202 was not returned."
            );
        }
    }

    if (responseBody) {
        console.log("API response:");
        console.log(responseBody);
    }

    console.log("------------------------------------");
}

// ------------------------------------
// STEP 11: RUN SCRIPT
// ------------------------------------

const mode = process.argv[2];

sendEvents(mode).catch(error => {
    console.error("ERROR:", error.message);
    process.exitCode = 1;
});
