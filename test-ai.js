
require("dotenv").config();

const db = require("./DB/db");

const {
    analyzeWebsite
} = require("./services/ai.service");


async function testAI() {

    try {

        console.log(
            "Starting website AI analysis..."
        );


        const question = `

            Проаналізуй активність відвідувачів
            вебсайту за обраний період.

            Визнач найбільш популярні сторінки
            та товари, особливості поведінки
            користувачів і надай рекомендації
            для адміністратора вебсайту.

        `;


        const result = await analyzeWebsite(

            question,

            7
        );


        console.log("\nAI Response:\n");

        console.log(result.answer);


        console.log("\nModel:");

        console.log(result.model);


        console.log("\nAnalytics period:");

        console.log(result.period);


        console.log("\nToken usage:");

        console.log(result.usage);


        console.log("\nPerformance:");

        console.log(result.performance);


        console.log("\nGenerated at:");

        console.log(result.generated_at);


    } catch (error) {

        console.error("\nAI analysis error:");

        console.error({

            status: error.status,

            code: error.code,

            message: error.message
        });

        process.exitCode = 1;


    } finally {

        await db.end();
    }
}


testAI();
