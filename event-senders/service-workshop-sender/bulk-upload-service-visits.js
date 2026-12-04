const fs = require("fs");
const path = require("path");

const {
    getDataCloudAccessToken
} = require("../website-event-sender/salesforce-auth");

// Cofiguration for the bulk upload of ServiceVisit records to Salesforce via the Data 360 API.
const CONNECTOR = "Metro_Motors_Service_Workshop";
const OBJECT_NAME = "ServiceVisit";

const CSV_FILE = path.resolve(
    __dirname,
    "../../source-data/Metro_Motors_Source_Data/03_Service_workshop/service_visits.csv"
);

const EXPECTED_HEADERS = [
    "visit_id",
    "dealership_code",
    "dms_customer_no",
    "vin",
    "visit_date",
    "mileage_km",
    "work_type",
    "pay_type",
    "invoice_amount_zar",
    "contact_name",
    "contact_phone",
    "contact_email"
];

const MAX_FILE_SIZE = 150 * 1024 * 1024;

// STEP 1: Validate CSV file existence, size, encoding, and headers before upload.
function loadCsv() {
    if (!fs.existsSync(CSV_FILE)) {
        throw new Error(`CSV file not found: ${CSV_FILE}`);
    }

    const csvBuffer = fs.readFileSync(CSV_FILE);

    if (csvBuffer.length === 0) {
        throw new Error("The CSV file is empty.");
    }

    if (csvBuffer.length > MAX_FILE_SIZE) {
        throw new Error("CSV exceeds Salesforce's 150 MB file limit.");
    }

    // Confirm that the file contains valid UTF-8.
    const csvText = new TextDecoder("utf-8", {
        fatal: true
    }).decode(csvBuffer);

    const firstLine = csvText
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/, 1)[0];

    const actualHeaders = firstLine.split(",");

    if (
        actualHeaders.length !== EXPECTED_HEADERS.length ||
        !EXPECTED_HEADERS.every(
            (header, index) => actualHeaders[index] === header
        )
    ) {
        throw new Error(
            "CSV headers do not match the ServiceVisit schema.\n" +
            `Expected: ${EXPECTED_HEADERS.join(",")}\n` +
            `Found: ${actualHeaders.join(",")}`
        );
    }

    return {
        csvBuffer,
        fileSize: csvBuffer.length
    };
}

// STEP 2: API request helper function for making authenticated requests to the Data 360 API.
async function apiRequest(url, method, accessToken, body, contentType) {
    const headers = {
        Authorization: `Bearer ${accessToken}`
    };

    if (contentType) {
        headers["Content-Type"] = contentType;
    }

    const response = await fetch(url, {
        method,
        headers,
        body
    });

    const responseText = await response.text();

    let responseBody = null;

    try {
        responseBody = responseText
            ? JSON.parse(responseText)
            : null;
    } catch {
        responseBody = responseText;
    }

    if (!response.ok) {
        throw new Error(
            `${method} request failed. HTTP ${response.status}: ` +
            `${JSON.stringify(responseBody)}`
        );
    }

    return responseBody;
}

// STEP 3: Check CSV file for size, encoding, and headers without uploading any data. This is useful for preflight validation.
function checkCsv() {
    const { fileSize } = loadCsv();

    console.log("------------------------------------");
    console.log("SERVICE WORKSHOP CSV VALIDATION");
    console.log("------------------------------------");
    console.log(`Connector: ${CONNECTOR}`);
    console.log(`Object: ${OBJECT_NAME}`);
    console.log(`File: ${CSV_FILE}`);
    console.log(`File size: ${(fileSize / 1024 / 1024).toFixed(2)} MB`);
    console.log(`Expected columns: ${EXPECTED_HEADERS.length}`);
    console.log("CSV headers: VALID");
    console.log("UTF-8 encoding: VALID");
    console.log("------------------------------------");
    console.log("Preflight successful. No records uploaded.");
}

// STEP 4: Create a new bulk job in Salesforce for the ServiceVisit object. This prepares Salesforce to receive the CSV data.
async function createBulkJob(baseUrl, accessToken) {
    const endpoint = `${baseUrl}/api/v1/ingest/jobs`;

    const payload = {
        object: OBJECT_NAME,
        operation: "upsert",
        sourceName: CONNECTOR
    };

    const result = await apiRequest(
        endpoint,
        "POST",
        accessToken,
        JSON.stringify(payload),
        "application/json"
    );

    if (!result || !result.id) {
        throw new Error(
            `Salesforce did not return a bulk job ID: ${JSON.stringify(result)}`
        );
    }

    console.log("Bulk job created.");
    console.log("Job ID:", result.id);
    console.log("Job state:", result.state);

    return result.id;
}

// STEP 5: Upload the CSV data to the Salesforce bulk job. This sends the actual ServiceVisit records to Salesforce for processing.
async function uploadCsv(baseUrl, accessToken, jobId, csvBuffer) {
    const endpoint =
        `${baseUrl}/api/v1/ingest/jobs/${encodeURIComponent(jobId)}/batches`;

    const result = await apiRequest(
        endpoint,
        "PUT",
        accessToken,
        csvBuffer,
        "text/csv"
    );

    console.log("CSV upload accepted by Data 360.");
    console.log("Upload response:", result || "HTTP request successful.");
}

// STEP 6: Close the bulk job in Salesforce to signal that all data has been uploaded. This allows Salesforce to start processing the uploaded records.
async function closeBulkJob(baseUrl, accessToken, jobId) {
    const endpoint =
        `${baseUrl}/api/v1/ingest/jobs/${encodeURIComponent(jobId)}`;

    const result = await apiRequest(
        endpoint,
        "PATCH",
        accessToken,
        JSON.stringify({
            state: "UploadComplete"
        }),
        "application/json"
    );

    console.log("Bulk job closed.");
    console.log("Job state:", result?.state || "UploadComplete");
}

// STEP 7: Monitor the bulk job status in Salesforce until it completes or fails. This polls the job status at regular intervals to track progress.
async function monitorBulkJob(baseUrl, accessToken, jobId) {
    const endpoint =
        `${baseUrl}/api/v1/ingest/jobs/${encodeURIComponent(jobId)}`;

    const maxAttempts = 180;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const result = await apiRequest(
            endpoint,
            "GET",
            accessToken
        );

        const state = result?.state;

        console.log(
            `Check ${attempt}/${maxAttempts} - Job state: ${state}`
        );

        if (state === "JobComplete") {
            console.log("------------------------------------");
            console.log("SERVICE WORKSHOP INGESTION COMPLETE");
            console.log("------------------------------------");
            console.log(JSON.stringify(result, null, 2));
            return;
        }

        if (state === "Failed" || state === "Aborted") {
            throw new Error(
                `Bulk job ended with state ${state}:\n` +
                JSON.stringify(result, null, 2)
            );
        }

        await new Promise(resolve => setTimeout(resolve, 10000));
    }

    throw new Error(
        `Monitoring timed out. Job ${jobId} may still be processing.`
    );
}

// STEP 8: Run the full bulk upload process: validate CSV, authenticate, create job, upload CSV, close job, and monitor status.
async function uploadServiceVisits() {
    const { csvBuffer, fileSize } = loadCsv();

    console.log("------------------------------------");
    console.log("METRO MOTORS SERVICE WORKSHOP BULK UPLOAD");
    console.log("------------------------------------");
    console.log(`Connector: ${CONNECTOR}`);
    console.log(`Object: ${OBJECT_NAME}`);
    console.log(`CSV size: ${(fileSize / 1024 / 1024).toFixed(2)} MB`);

    console.log("\nAuthenticating with Data 360...");

    const token = await getDataCloudAccessToken();

    if (!token.access_token || !token.instance_url) {
        throw new Error("Invalid Data 360 authentication response.");
    }

    const baseUrl = (
        token.instance_url.startsWith("http")
            ? token.instance_url
            : `https://${token.instance_url}`
    ).replace(/\/$/, "");

    console.log("\nStarting bulk ingestion...");

    const jobId = await createBulkJob(baseUrl, token.access_token);

    try {
        await uploadCsv(
            baseUrl,
            token.access_token,
            jobId,
            csvBuffer
        );

        await closeBulkJob(
            baseUrl,
            token.access_token,
            jobId
        );
    } catch (error) {
        console.error("Upload or close operation failed.");
        console.error("Bulk job ID:", jobId);
        throw error;
    }

    console.log("\nMonitoring Salesforce processing...");
    console.log("This may take several minutes.");

    await monitorBulkJob(
        baseUrl,
        token.access_token,
        jobId
    );
}

// STEP 9: Command-line interface to allow users to check the CSV or perform the upload by passing arguments when running the script.
const command = process.argv[2];

if (command === "check") {
    try {
        checkCsv();
    } catch (error) {
        console.error("VALIDATION ERROR:", error.message);
        process.exitCode = 1;
    }
} else if (command === "upload") {
    uploadServiceVisits().catch(error => {
        console.error("BULK UPLOAD ERROR:", error.message);
        process.exitCode = 1;
    });
} else {
    console.log("Usage:");
    console.log("node bulk-upload-service-visits.js check");
    console.log("node bulk-upload-service-visits.js upload");
}
