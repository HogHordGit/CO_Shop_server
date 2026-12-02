require("dotenv").config();

const {
    generateAIResponse
} = require("./services/gemini.service");

// Test Gemini API

async function testGemini() {

    try {

        console.log(
            "Connecting to Gemini API..."
        );

        const instructions = `

            Ти є інтелектуальним асистентом
            з моніторингу та адміністрування вебсайтів.

            Аналізуй лише надані статистичні дані.

            Не вигадуй числові показники.

            Якщо інформації недостатньо,
            зазначай це у відповіді.

            Відповідай українською мовою.
        `;

        const analyticsData = {

            period_days: 7,

            total_visitors: 120,

            total_sessions: 180,

            total_page_views: 450,

            total_product_views: 210,

            total_button_clicks: 85,

            avg_session_duration: 135,

            avg_page_duration: 48,

            avg_product_duration: 62
        };

        const input = `

            Статистика вебсайту:

            ${JSON.stringify(analyticsData, null, 2)}

            Показники тривалості наведені в секундах.

            Проаналізуй активність відвідувачів,
            сформуй короткий висновок та надай
            три рекомендації для адміністратора.
        `;

        const result = await generateAIResponse(

            instructions,

            input
        );

        console.log("\nAI Response:\n");

        console.log(result.answer);

        console.log("\nModel:");

        console.log(result.model);

        console.log("\nToken usage:");

        console.log(result.usage);

        console.log(

            "\nResponse time:",

            result.response_time_ms,

            "ms"
        );

    } catch (error) {

        console.error("Gemini API Error:", {

            status: error.status,

            message: error.message
        });

        process.exitCode = 1;
    }
}

testGemini();