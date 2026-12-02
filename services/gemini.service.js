
let client = null;

// Initialize Gemini client

async function getClient() {

    if (!process.env.GEMINI_API_KEY) {

        throw new Error(
            "GEMINI_API_KEY is not configured"
        );
    }

    if (!client) {

        const { GoogleGenAI } =
            await import("@google/genai");

        client = new GoogleGenAI({

            apiKey: process.env.GEMINI_API_KEY,

            httpOptions: {
                timeout: 60000
            }
        });
    }

    return client;
}

// Generate AI response

async function generateAIResponse(
    instructions,
    input
) {

    const ai = await getClient();

    const model =
        process.env.GEMINI_MODEL ||
        "gemini-3.8-flash";

    const startTime = Date.now();

    const response = await ai.models.generateContent({

        model: model,

        contents: input,

        config: {

            systemInstruction: instructions,

            maxOutputTokens: 4096
        }
    });

    const finishReason =
        response.candidates?.[0]?.finishReason;

    if (finishReason && finishReason !== "STOP") {

        throw new Error(
            `Gemini response stopped: ${finishReason}`
        );
    }

    const answer = response.text?.trim();

    if (!answer) {

        throw new Error(
            "Gemini returned an empty response"
        );
    }

    return {

        answer: answer,

        model: response.modelVersion || model,

        response_time_ms: Date.now() - startTime,

        usage: {

            input_tokens:
                response.usageMetadata
                    ?.promptTokenCount ?? 0,

            output_tokens:
                response.usageMetadata
                    ?.candidatesTokenCount ?? 0,

            thinking_tokens:
                response.usageMetadata
                    ?.thoughtsTokenCount ?? 0,

            total_tokens:
                response.usageMetadata
                    ?.totalTokenCount ?? 0
        }
    };
}

module.exports = {

    generateAIResponse
};