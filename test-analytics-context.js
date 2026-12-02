
require("dotenv").config();

const db = require("./DB/db");

const {
    getAnalyticsContext
} = require("./services/analytics-context.service");


async function testAnalyticsContext() {

    try {

        console.log(
            "Loading analytics data from PostgreSQL..."
        );

        const startTime = Date.now();


        const context =
            await getAnalyticsContext(7);


        console.log("\nAnalytics context:\n");

        console.log(
            JSON.stringify(context, null, 2)
        );


        const contextSize = Buffer.byteLength(

            JSON.stringify(context),

            "utf8"
        );


        console.log(

            "\nContext size:",

            contextSize,

            "bytes"
        );


        console.log(

            "Database processing time:",

            Date.now() - startTime,

            "ms"
        );


    } catch (error) {

        console.error(
            "Analytics context error:",
            error.message
        );

        console.error(
            "Error code:",
            error.code
        );

        process.exitCode = 1;

    } finally {

        await db.end();
    }
}


testAnalyticsContext();
