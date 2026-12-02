// Configuration for sending connected-car telemetry events to Data 360
const fs = require("fs");
const path = require("path");

const {
    getDataCloudAccessToken
} = require("../website-event-sender/salesforce-auth");

// Configure the output file path for generated telemetry events
const OUTPUT_FILE = path.resolve(
    __dirname,
    "../../generated-data/connected-cars/sample-telematics-events.json"
);

const REQUIRED_FIELDS = [
    "event_id",
    "event_timestamp",
    "fuel_or_charge_percent",
    "latitude",
    "longitude",
    "odometer_km",
    "vin",
    "warning_code"
];

// STEP 1: Load Telemetry Events from Generated JSON
function loadTelemetryEvents() {
    if (!fs.existsSync(OUTPUT_FILE)) {
        throw new Error(
            "Telemetry events not found. Run generate-telematics.js first."
        );
    }

    const payload = JSON.parse(
        fs.readFileSync(OUTPUT_FILE, "utf8")
    );

    if (!Array.isArray(payload.data) || payload.data.length === 0) {
        throw new Error(
            "Telemetry payload is empty or invalid."
        );
    }

    return payload.data;
}

// STEP 2: Validate and Normalize Telemetry Events
function normalizeEvents(events) {
    return events.map((event, index) => {
        const normalizedEvent = {};

        for (const field of REQUIRED_FIELDS) {
            if (!(field in event)) {
                throw new Error(
                    `Record ${index + 1} is missing field: ${field}`
                );
            }

            normalizedEvent[field] = event[field];
        }

        // Text fields: use empty strings instead of null
        normalizedEvent.warning_code =
            event.warning_code ?? "";

        // Missing GPS coordinates: use 999 as a sentinel
        normalizedEvent.latitude =
            event.latitude ?? 999;

        normalizedEvent.longitude =
            event.longitude ?? 999;

        if (!normalizedEvent.event_id || !normalizedEvent.vin) {
            throw new Error(
                `Record ${index + 1} has a missing identifier.`
            );
        }

        if (
            !normalizedEvent.event_timestamp ||
            Number.isNaN(Date.parse(normalizedEvent.event_timestamp))
        ) {
            throw new Error(
                `Record ${index + 1} has an invalid timestamp.`
            );
        }

        return normalizedEvent;
    });
}



// STEP 3: Send Telemetry Events to Data 360
async function sendTelemetry(mode) {

    if (!["test", "send"].includes(mode)) {
        throw new Error(
            "Usage: node send-telematics.js test|send [--all]"
        );
    }

    // Load and validate generated events
    const allEvents = loadTelemetryEvents();
    const normalizedEvents = normalizeEvents(allEvents);

    // Default: send only five events & Use --all to send all generated events.
    const sendAll = process.argv.includes("--all");

    const eventsToSend = sendAll
        ? normalizedEvents.slice(5)
        : normalizedEvents.slice(0, 5);

    if (eventsToSend.length === 0) {
        throw new Error("No telemetry events available.");
    }

    // STEP 4: Authenticate with Data 360 and get access token
    const token = await getDataCloudAccessToken();

    if (!token.access_token || !token.instance_url) {
        throw new Error(
            "Invalid Data 360 token response."
        );
    }

    // STEP 5: Read ingestion configuration from environment variables
    const connector =
        process.env.SF_TELEMETRY_INGEST_CONNECTOR;

    const objectName =
        process.env.SF_TELEMETRY_INGEST_OBJECT;

    if (!connector || !objectName) {
        throw new Error(
            "Missing telemetry ingestion configuration in .env"
        );
    }

    // STEP 6: Build the ingestion endpoint URL
    const baseUrl = (
        token.instance_url.startsWith("http")
            ? token.instance_url
            : `https://${token.instance_url}`
    ).replace(/\/$/, "");

    const endpoint =
        `${baseUrl}/api/v1/ingest/sources/` +
        `${encodeURIComponent(connector)}/` +
        `${encodeURIComponent(objectName)}`;

    const requestUrl = mode === "test"
        ? `${endpoint}/actions/test`
        : endpoint;

    // STEP 7: Prepare payload and log details
    const payload = {
        data: eventsToSend
    };

    const payloadJson = JSON.stringify(payload);

    const payloadSize = Buffer.byteLength(
        payloadJson,
        "utf8"
    );

    console.log("------------------------------------");
    console.log("METRO MOTORS CONNECTED-CAR SENDER");
    console.log("------------------------------------");

    console.log(`Mode: ${mode.toUpperCase()}`);
    console.log(`Connector: ${connector}`);
    console.log(`Object: ${objectName}`);
    console.log(`Total generated events: ${allEvents.length}`);
    console.log(`Events selected: ${eventsToSend.length}`);
    console.log(`Payload size: ${payloadSize} bytes`);
    console.log(`Data 360 API Host: ${baseUrl}`);
    console.log(`Ingestion Endpoint: ${requestUrl}`);

    if (payloadSize > 200 * 1024) {
        throw new Error(
            "Payload exceeds the 200 KB streaming limit."
        );
    }

    // STEP 9: Send the telemetry events to Data 360
    const response = await fetch(requestUrl, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${token.access_token}`,
            "Content-Type": "application/json"
        },
        body: payloadJson
    });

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

    // STEP 10: Handle response and log results
    if (!response.ok) {
        console.error("Telemetry ingestion failed:");
        console.error(
            JSON.stringify(responseBody, null, 2)
        );

        throw new Error(
            "Connected-car telemetry submission was unsuccessful."
        );
    }

    if (mode === "test") {
        console.log(
            "Telemetry validation request succeeded."
        );
    } else {
        console.log(
            "Telemetry events accepted by Data 360."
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

// STEP 11: Run the script with the specified mode (test or send)
const mode = process.argv[2];

sendTelemetry(mode).catch(error => {
    console.error("ERROR:", error.message);
    process.exitCode = 1;
});
