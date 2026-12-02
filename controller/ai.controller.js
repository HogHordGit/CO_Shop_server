
const express = require("express");

const { rateLimit } = require("express-rate-limit");

const {
    analyzeWebsite
} = require("../services/ai.service");

const adminAuthMiddleware =
    require("../middleware/admin-auth.middleware");


const router = express.Router();


// Configuration

const ALLOWED_PERIODS = [7, 14, 30, 90];

const MAX_QUESTION_LENGTH = 2000;


// Active AI requests

const activeRequests = new Set();


// AI request rate limiter

const aiRateLimiter = rateLimit({

    windowMs: 60 * 1000,

    limit: 5,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    keyGenerator: (req) => {

        return `admin:${req.admin.id}`;
    },

    message: {

        message: "Too many AI requests. Please try again later."
    }
});


// AI Chat endpoint

router.post(

    "/api/v1/ai/chat",

    adminAuthMiddleware,

    aiRateLimiter,

    async (req, res) => {

        const {
            question,
            days = 7
        } = req.body || {};


        // Validate question

        if (typeof question !== "string") {

            return res.status(400).json({

                message: "Question must be a string"
            });
        }


        const normalizedQuestion = question.trim();


        if (!normalizedQuestion) {

            return res.status(400).json({

                message: "Question cannot be empty"
            });
        }


        if (
            normalizedQuestion.length >
            MAX_QUESTION_LENGTH
        ) {

            return res.status(400).json({

                message: "Question is too long"
            });
        }


        // Validate analytics period

        if (!ALLOWED_PERIODS.includes(days)) {

            return res.status(400).json({

                message: "Invalid analytics period",

                allowed_periods: ALLOWED_PERIODS
            });
        }


        // Prevent simultaneous AI requests

        const adminId = String(req.admin.id);


        if (activeRequests.has(adminId)) {

            return res.status(409).json({

                message: "An AI request is already being processed"
            });
        }


        activeRequests.add(adminId);


        try {

            // Generate AI analytics response

            const result = await analyzeWebsite(

                normalizedQuestion,

                days
            );


            return res.status(200).json({

                message: "AI analysis completed successfully",

                ...result
            });


        } catch (error) {

            console.error("AI analysis error:", {

                status: error.status,

                code: error.code,

                name: error.name
            });


            // Gemini API rate limit

            if (Number(error.status) === 429) {

                return res.status(429).json({

                    message: "AI service quota exceeded. Please try again later."
                });
            }


            // Gemini API unavailable

            if (Number(error.status) === 503) {

                return res.status(503).json({

                    message: "AI service is temporarily unavailable. Please try again later."
                });
            }


            // AI response timeout

            if (
                Number(error.status) === 504 ||
                error.name === "AbortError" ||
                error.name === "TimeoutError" ||
                error.code === "ETIMEDOUT"
            ) {

                return res.status(504).json({

                    message: "AI service response timeout"
                });
            }


            // Internal server error

            return res.status(500).json({

                message: "Failed to generate AI analysis"
            });


        } finally {

            activeRequests.delete(adminId);
        }
    }
);


module.exports = router;
