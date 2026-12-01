// Salesforce authentication using JWT Bearer Token Flow
const fs = require("fs");
const path = require("path");
const jwt = require("jsonwebtoken");
require("dotenv").config({
    path: path.join(__dirname, ".env")
});

// STEP 1: Create a signed JWT for Salesforce authentication
function createJwt() {
    const privateKeyPath = path.resolve(
        __dirname,
        process.env.SF_PRIVATE_KEY_PATH || "./certs/server.pkcs8.key" // Path to the private key file
    );

    const privateKey = fs.readFileSync(privateKeyPath, "utf8"); // Read the private key from the file

    const payload = {
        iss: process.env.SF_CLIENT_ID, // Identifies External Client App
        sub: process.env.SF_USERNAME, // Identifies the Salesforce user
        aud: process.env.SF_LOGIN_URL || "https://test.salesforce.com", // Identifies the Salesforce instance
        exp: Math.floor(Date.now() / 1000) + 180 // Token expiration time (3 minutes from now)
    };

    return jwt.sign(payload, privateKey, {
        algorithm: "RS256" // Used for algorithm for signing
    });
}

// STEP 2: Exchange the signed JWT for a Salesforce access token
async function getSalesforceAccessToken() {
    const requiredVariables = [
        "SF_CLIENT_ID",
        "SF_USERNAME"
    ];

    // Check for required environment variables
    for (const variable of requiredVariables) {
        if (!process.env[variable]) {
            throw new Error(`Missing environment variable: ${variable}`);
        }
    }

    // Create a signed JWT for authentication
    const assertion = createJwt();

    // Determine the Salesforce login URL
    const loginUrl = (
        process.env.SF_LOGIN_URL || "https://test.salesforce.com"
    ).replace(/\/$/, "");

    // Make a POST request to Salesforce's token endpoint
    const response = await fetch(
        `${loginUrl}/services/oauth2/token`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: new URLSearchParams({
                grant_type:
                    "urn:ietf:params:oauth:grant-type:jwt-bearer",
                assertion
            })
        }
    );

    // Parse the JSON response from Salesforce
    const result = await response.json();

    if (!response.ok) {
        throw new Error(
            `Salesforce authentication failed: ${
                result.error_description || result.error
            }`
        );
    }

    if (!result.access_token || !result.instance_url) {
        throw new Error("Salesforce did not return the required token details.");
    }

    console.log("Salesforce authentication successful.");

    return result;
}

// STEP 3: Exchange Salesforce token for Data 360 access token
async function getDataCloudAccessToken() {
        const salesforceToken = await getSalesforceAccessToken();

        // Construct the Data 360 token exchange URL
        const exchangeUrl =
            `${salesforceToken.instance_url}/services/a360/token`;

        // Make a POST request to Data 360's token exchange endpoint
        const response = await fetch(exchangeUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: new URLSearchParams({
                grant_type:
                    "urn:salesforce:grant-type:external:cdp",
                subject_token: salesforceToken.access_token,
                subject_token_type:
                    "urn:ietf:params:oauth:token-type:access_token"
            })
        });

        // Parse the JSON response from Data 360
        const result = await response.json();

        if (!response.ok) {
            throw new Error(
                `Data 360 token exchange failed: ${
                    result.error_description || result.error ||
                    JSON.stringify(result)
                }`
            );
        }

        // Validate the response to ensure it contains the required token details
        if (!result.access_token || !result.instance_url) {
            throw new Error(
                "Data 360 did not return the required token details."
            );
        }

        console.log("Data 360 authentication successful!");
        console.log("Data 360 Instance URL:", result.instance_url);
        console.log("Token expires in:", result.expires_in, "seconds");

        return result;
}

// Export the functions for use in other modules
module.exports = {
    getSalesforceAccessToken,
    getDataCloudAccessToken
};
