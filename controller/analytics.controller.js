const express = require("express");
const router = express.Router();
const db = require("../DB/db");

// Допустимые типы событий
const allowedEvents = [
    "session_start",
    "page_view",
    "product_view",
    "heartbeat",
    "page_duration",
    "product_duration",
    "button_click",
    "scroll_depth"
];

// Проверка формата UUID
const isUUID = (value) => {
    return typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
};

const adminAuthMiddleware = require(
    "../middleware/admin-auth.middleware"
);

router.use("/api/v1/analytics", (req, res, next) => {

    if (
        req.method === "GET" ||
        req.method === "HEAD"
    ) {
        return adminAuthMiddleware(
            req,
            res,
            next
        );
    }

    return next();
});

// Регистрация пользовательской активности
router.post("/api/v1/analytics/event", async (req, res) => {

    const {
        event_id,
        visitor_id,
        session_id,
        event_type,
        page_url,
        product_id = null,
        device_type = null,
        browser = null,
        operating_system = null,
        referrer = null,
        event_data = {}
    } = req.body || {};

    // Проверка идентификаторов
    if (
        !isUUID(event_id) ||
        !isUUID(visitor_id) ||
        !isUUID(session_id)
    ) {
        return res.status(400).json({
            message: "Invalid UUID"
        });
    }

    // Проверка типа события
    if (!allowedEvents.includes(event_type)) {
        return res.status(400).json({
            message: "Invalid event type"
        });
    }

    // Проверка адреса страницы
    if (
        typeof page_url !== "string" ||
        !page_url.startsWith("/") ||
        page_url.length > 2048
    ) {
        return res.status(400).json({
            message: "Invalid page URL"
        });
    }

    // Проверка идентификатора товара
    if (
        product_id !== null &&
        (!Number.isInteger(product_id) ||
            product_id <= 0 ||
            product_id > 2147483647)
    ) {
        return res.status(400).json({
            message: "Invalid product ID"
        });
    }

    if (
        (
            event_type === "product_view" ||
            event_type === "product_duration"
        ) &&
        product_id === null
    ) {
        return res.status(400).json({
            message: "Product ID is required"
        });
    }

    // Проверка дополнительных данных
    const optionalFields = [
        [device_type, 50],
        [browser, 100],
        [operating_system, 100],
        [referrer, 2048]
    ];

    if (optionalFields.some(([value, max]) =>
        value !== null &&
        (typeof value !== "string" ||
            value.length > max)
    )) {
        return res.status(400).json({
            message: "Invalid session data"
        });
    }

    if (
        !event_data ||
        typeof event_data !== "object" ||
        Array.isArray(event_data)
    ) {
        return res.status(400).json({
            message: "Invalid event data"
        });
    }

    let client;

    // Проверка продолжительности просмотра
    if (
        event_type === "page_duration" ||
        event_type === "product_duration"
    ) {
        const duration = event_data.duration_ms;

        if (
            !Number.isSafeInteger(duration) ||
            duration <= 0
        ) {
            return res.status(400).json({
                message: "Invalid duration_ms"
            });
        }
    }
    if (event_type === "button_click") {

        const buttonId = event_data.button_id;

        if (
            typeof buttonId !== "string" ||
            buttonId.trim().length === 0 ||
            buttonId.length > 100
        ) {
            return res.status(400).json({
                message: "Invalid button_id"
            });
        }
    }
    if (event_type === "scroll_depth") {

        const depth = event_data.depth_percent;

        if (![25, 50, 75, 100].includes(depth)) {

            return res.status(400).json({
                message: "Invalid depth_percent"
            });
        }
    }

    try {
        client = await db.connect();

        // Начало транзакции
        await client.query("BEGIN");

        // 1. Регистрация посетителя
        await client.query(`
            INSERT INTO analytics.visitors (
                visitor_id,
                first_visit,
                last_visit
            )
            VALUES ($1, NOW(), NOW())
            ON CONFLICT (visitor_id)
            DO UPDATE SET
                last_visit = NOW()
        `, [visitor_id]);

        // 2. Регистрация сеанса
        const sessionResult = await client.query(`
            INSERT INTO analytics.sessions (
                session_id,
                visitor_id,
                started_at,
                last_activity,
                device_type,
                browser,
                operating_system,
                referrer
            )
            VALUES (
                $1, $2, NOW(), NOW(),
                $3, $4, $5, $6
            )
            ON CONFLICT (session_id)
            DO UPDATE SET
                last_activity = NOW()
            WHERE analytics.sessions.visitor_id =
                EXCLUDED.visitor_id
            RETURNING session_id
        `, [
            session_id,
            visitor_id,
            device_type,
            browser,
            operating_system,
            referrer
        ]);

        // Проверка принадлежности сеанса
        if (sessionResult.rowCount === 0) {
            await client.query("ROLLBACK");

            return res.status(409).json({
                message: "Session visitor mismatch"
            });
        }

        // Обработка сигнала присутствия пользователя
        if (event_type === "heartbeat") {

            await client.query("COMMIT");

            return res.status(200).json({
                message: "Heartbeat successfully registered",
                event_id: event_id
            });
        }

        // 3. Регистрация события
        const eventResult = await client.query(`
            INSERT INTO analytics.events (
                event_id,
                session_id,
                event_type,
                page_url,
                product_id,
                event_time,
                event_data
            )
            VALUES (
                $1, $2, $3, $4,
                $5, NOW(), $6::jsonb
            )
            ON CONFLICT (event_id)
            DO NOTHING
            RETURNING event_id
        `, [
            event_id,
            session_id,
            event_type,
            page_url,
            product_id,
            JSON.stringify(event_data)
        ]);

        // Проверка повторного события
        if (eventResult.rowCount === 0) {
            await client.query("ROLLBACK");

            return res.status(200).json({
                message: "Event already registered",
                event_id: event_id
            });
        }

        // Подтверждение транзакции
        await client.query("COMMIT");

        return res.status(201).json({
            message: "Event successfully registered",
            event_id: event_id
        });

    } catch (error) {

        if (client) {
            await client.query("ROLLBACK")
                .catch(console.error);
        }

        console.error("Analytics error:", error);

        if (error.code === "23503") {
            return res.status(400).json({
                message: "Referenced record does not exist"
            });
        }

        return res.status(500).json({
            message: "Analytics database error"
        });

    } finally {

        if (client) {
            client.release();
        }
    }
});

// Получение количества активных посетителей
router.get("/api/v1/analytics/online", async (req, res) => {

    try {

        const result = await db.query(`
            SELECT
                COUNT(DISTINCT visitor_id)::INTEGER
                    AS online_visitors
            FROM analytics.sessions
            WHERE last_activity >=
                NOW() - INTERVAL '90 seconds'
        `);

        return res.status(200).json({
            online_visitors:
            result.rows[0].online_visitors
        });

    } catch (error) {

        console.error(
            "Online visitors error:",
            error
        );

        return res.status(500).json({
            message: "Analytics database error",
            details: error.message,
            code: error.code
        });
    }
});

router.get("/api/v1/analytics/summary", async (req, res) => {

    const period = req.query.days ?? "7";

    const days = period === "all"
        ? null
        : Number(period);

    if (
        days !== null &&
        (
            !Number.isInteger(days) ||
            ![7, 14, 30, 90].includes(days)
        )
    ) {
        return res.status(400).json({
            message: "Invalid period"
        });
    }

    try {

        const result = await db.query(`

            WITH bounds AS (

                SELECT

                    CASE

                        WHEN $1::INTEGER IS NULL
                THEN '-infinity'::TIMESTAMPTZ

                ELSE (
                (
                NOW() AT TIME ZONE 'Europe/Kyiv'
                )::DATE - ($1::INTEGER - 1)
                )::TIMESTAMP
                AT TIME ZONE 'Europe/Kyiv'

            END AS start_date

            ),

            filtered_sessions AS (

                SELECT *

                FROM analytics.sessions

                WHERE started_at >= (
                    SELECT start_date FROM bounds
                )

                AND started_at <= NOW()

            ),

            filtered_events AS (

                SELECT

                    e.*,
                    s.visitor_id

                FROM analytics.events e

                JOIN analytics.sessions s
                    ON e.session_id = s.session_id

                WHERE e.event_time >= (
                    SELECT start_date FROM bounds
                )

                AND e.event_time <= NOW()

            ),

            session_stats AS (

                SELECT

                    COUNT(*)::INTEGER
                        AS total_sessions,

                    COALESCE(
                        ROUND(
                            AVG(
                                EXTRACT(
                                    EPOCH FROM
                                    (last_activity - started_at)
                                )
                            )
                        ),
                        0
                    )::INTEGER AS avg_session_duration

                FROM filtered_sessions

            ),

            event_stats AS (

                SELECT

                    COUNT(DISTINCT visitor_id)
                        ::INTEGER AS total_visitors,

                    COUNT(*) FILTER (
                        WHERE event_type = 'page_view'
                    )::INTEGER AS total_page_views,

                    COUNT(*) FILTER (
                        WHERE event_type = 'product_view'
                    )::INTEGER AS total_product_views,

                    COUNT(*) FILTER (
                        WHERE event_type = 'button_click'
                    )::INTEGER AS total_button_clicks,

                    COALESCE(
                        ROUND(
                            AVG(
                                (event_data->>'duration_ms')::NUMERIC
                            ) FILTER (
                                WHERE event_type = 'page_duration'
                            ) / 1000
                        ),
                        0
                    )::INTEGER AS avg_page_duration,

                    COALESCE(
                        ROUND(
                            AVG(
                                (event_data->>'duration_ms')::NUMERIC
                            ) FILTER (
                                WHERE event_type = 'product_duration'
                            ) / 1000
                        ),
                        0
                    )::INTEGER AS avg_product_duration

                FROM filtered_events

            ),

            online_stats AS (

                SELECT

                    COUNT(DISTINCT visitor_id)
                        ::INTEGER AS online_visitors

                FROM analytics.sessions

                WHERE last_activity >=
                    NOW() - INTERVAL '90 seconds'

            )

            SELECT

                e.total_visitors,

                s.total_sessions,

                e.total_page_views,

                e.total_product_views,

                e.total_button_clicks,

                o.online_visitors,

                s.avg_session_duration,

                e.avg_page_duration,

                e.avg_product_duration

            FROM event_stats e

                     CROSS JOIN session_stats s

                     CROSS JOIN online_stats o

        `, [days]);

        return res.status(200).json(result.rows[0]);

    } catch (error) {

        console.error("Analytics summary error:", error);

        return res.status(500).json({
            message: "Analytics database error"
        });
    }
});

router.get("/api/v1/analytics/traffic", async (req, res) => {

    const days = Number(req.query.days ?? 7);

    if (
        !Number.isInteger(days) ||
        ![7, 14, 30, 90].includes(days)
    ) {
        return res.status(400).json({
            message: "Invalid period"
        });
    }

    try {

        const result = await db.query(`

            WITH bounds AS (

                SELECT
                    (NOW() AT TIME ZONE 'Europe/Kyiv')::DATE
                        AS today

            ),

            date_series AS (

                SELECT generate_series(
                    today - ($1::INTEGER - 1),
                    today,
                    INTERVAL '1 day'
                )::DATE AS day

                FROM bounds

            ),

            session_stats AS (

                SELECT
                    (started_at AT TIME ZONE
                        'Europe/Kyiv')::DATE AS day,

                    COUNT(*)::INTEGER AS sessions

                FROM analytics.sessions

                WHERE started_at >= (
                    SELECT MIN(day)::TIMESTAMP
                        AT TIME ZONE 'Europe/Kyiv'
                    FROM date_series
                )

                GROUP BY 1

            ),

            event_stats AS (

                SELECT
                    (e.event_time AT TIME ZONE
                        'Europe/Kyiv')::DATE AS day,

                    COUNT(DISTINCT s.visitor_id)
                        ::INTEGER AS visitors,

                    COUNT(*) FILTER (
                        WHERE e.event_type = 'page_view'
                    )::INTEGER AS page_views,

                    COUNT(*) FILTER (
                        WHERE e.event_type = 'product_view'
                    )::INTEGER AS product_views,

                    COUNT(*) FILTER (
                        WHERE e.event_type = 'button_click'
                    )::INTEGER AS button_clicks

                FROM analytics.events e

                JOIN analytics.sessions s
                    ON e.session_id = s.session_id

                WHERE e.event_time >= (
                    SELECT MIN(day)::TIMESTAMP
                        AT TIME ZONE 'Europe/Kyiv'
                    FROM date_series
                )

                GROUP BY 1

            )

            SELECT

                TO_CHAR(d.day, 'YYYY-MM-DD') AS date,

                COALESCE(e.visitors, 0) AS visitors,

                COALESCE(s.sessions, 0) AS sessions,

                COALESCE(e.page_views, 0) AS page_views,

                COALESCE(e.product_views, 0) AS product_views,

                COALESCE(e.button_clicks, 0) AS button_clicks

            FROM date_series d

            LEFT JOIN session_stats s
                ON d.day = s.day

            LEFT JOIN event_stats e
                ON d.day = e.day

            ORDER BY d.day ASC

        `, [days]);

        return res.status(200).json(result.rows);

    } catch (error) {

        console.error("Analytics traffic error:", error);

        return res.status(500).json({
            message: "Analytics database error"
        });
    }
});

router.get("/api/v1/analytics/pages", async (req, res) => {

    const days = Number(req.query.days ?? 7);

    if (
        !Number.isInteger(days) ||
        ![7, 14, 30, 90].includes(days)
    ) {
        return res.status(400).json({
            message: "Invalid period"
        });
    }

    try {

        const result = await db.query(`

            WITH bounds AS (

                SELECT (
                    (
                        NOW() AT TIME ZONE 'Europe/Kyiv'
                    )::DATE - ($1::INTEGER - 1)
                )::TIMESTAMP
                    AT TIME ZONE 'Europe/Kyiv'
                    AS start_date

            )

            SELECT

                e.page_url,

                COUNT(*) FILTER (
                    WHERE e.event_type = 'page_view'
                )::INTEGER AS page_views,

                COUNT(DISTINCT s.visitor_id) FILTER (
                    WHERE e.event_type = 'page_view'
                )::INTEGER AS unique_visitors,

                COUNT(DISTINCT e.session_id) FILTER (
                    WHERE e.event_type = 'page_view'
                )::INTEGER AS unique_sessions,

                COALESCE(
                    ROUND(
                        AVG(
                            (e.event_data->>'duration_ms')::NUMERIC
                        ) FILTER (
                            WHERE e.event_type = 'page_duration'
                        ) / 1000
                    ),
                    0
                )::INTEGER AS avg_duration,

                COALESCE(
                    ROUND(
                        SUM(
                            (e.event_data->>'duration_ms')::NUMERIC
                        ) FILTER (
                            WHERE e.event_type = 'page_duration'
                        ) / 1000
                    ),
                    0
                )::BIGINT AS total_duration,

                COUNT(*) FILTER (
                    WHERE e.event_type = 'button_click'
                )::INTEGER AS button_clicks

            FROM analytics.events e

            JOIN analytics.sessions s
                ON e.session_id = s.session_id

            WHERE e.event_time >= (
                SELECT start_date FROM bounds
            )

            AND e.event_time <= NOW()

            AND e.event_type IN (
                'page_view',
                'page_duration',
                'button_click'
            )

            GROUP BY e.page_url

            ORDER BY page_views DESC, e.page_url ASC

        `, [days]);

        return res.status(200).json(result.rows);

    } catch (error) {

        console.error("Analytics pages error:", error);

        return res.status(500).json({
            message: "Analytics database error"
        });
    }
});

router.get("/api/v1/analytics/products", async (req, res) => {

    const days = Number(req.query.days ?? 7);

    if (
        !Number.isInteger(days) ||
        ![7, 14, 30, 90].includes(days)
    ) {
        return res.status(400).json({
            message: "Invalid period"
        });
    }

    try {

        const result = await db.query(`

            WITH bounds AS (

                SELECT (
                    (
                        NOW() AT TIME ZONE 'Europe/Kyiv'
                    )::DATE - ($1::INTEGER - 1)
                )::TIMESTAMP
                    AT TIME ZONE 'Europe/Kyiv'
                    AS start_date

            ),

            product_stats AS (

                SELECT

                    e.product_id,

                    COUNT(*) FILTER (
                        WHERE e.event_type = 'product_view'
                    )::INTEGER AS product_views,

                    COUNT(DISTINCT s.visitor_id) FILTER (
                        WHERE e.event_type = 'product_view'
                    )::INTEGER AS unique_visitors,

                    COUNT(DISTINCT e.session_id) FILTER (
                        WHERE e.event_type = 'product_view'
                    )::INTEGER AS unique_sessions,

                    COALESCE(
                        ROUND(
                            AVG(
                                (e.event_data->>'duration_ms')::NUMERIC
                            ) FILTER (
                                WHERE e.event_type = 'product_duration'
                            ) / 1000
                        ),
                        0
                    )::INTEGER AS avg_duration,

                    COALESCE(
                        ROUND(
                            SUM(
                                (e.event_data->>'duration_ms')::NUMERIC
                            ) FILTER (
                                WHERE e.event_type = 'product_duration'
                            ) / 1000
                        ),
                        0
                    )::BIGINT AS total_duration

                FROM analytics.events e

                JOIN analytics.sessions s
                    ON e.session_id = s.session_id

                WHERE e.event_time >= (
                    SELECT start_date FROM bounds
                )

                AND e.event_time <= NOW()

                AND e.product_id IS NOT NULL

                AND e.event_type IN (
                    'product_view',
                    'product_duration'
                )

                GROUP BY e.product_id

            )

            SELECT

                c.id AS product_id,

                c.name AS product_name,

                c.img AS product_image,

                c.prise AS product_price,

                COALESCE(p.product_views, 0)
                    AS product_views,

                COALESCE(p.unique_visitors, 0)
                    AS unique_visitors,

                COALESCE(p.unique_sessions, 0)
                    AS unique_sessions,

                COALESCE(p.avg_duration, 0)
                    AS avg_duration,

                COALESCE(p.total_duration, 0)
                    AS total_duration

            FROM acc.clothes c

            LEFT JOIN product_stats p
                ON c.id = p.product_id

            ORDER BY product_views DESC, c.id ASC

        `, [days]);

        return res.status(200).json(result.rows);

    } catch (error) {

        console.error("Analytics products error:", error);

        return res.status(500).json({
            message: "Analytics database error"
        });
    }
});

async function getTechnicalStats(req, res, field) {

    const days = Number(req.query.days ?? 7);

    if (
        !Number.isInteger(days) ||
        ![7, 14, 30, 90].includes(days)
    ) {
        return res.status(400).json({
            message: "Invalid period"
        });
    }

    const allowedFields = [
        "device_type",
        "browser",
        "operating_system"
    ];

    if (!allowedFields.includes(field)) {

        return res.status(400).json({
            message: "Invalid statistics field"
        });
    }

    try {

        const result = await db.query(`

            WITH bounds AS (

                SELECT (
                    (
                        NOW() AT TIME ZONE 'Europe/Kyiv'
                    )::DATE - ($1::INTEGER - 1)
                )::TIMESTAMP
                    AT TIME ZONE 'Europe/Kyiv'
                    AS start_date

            ),

            technical_stats AS (

                SELECT

                    COALESCE(
                        NULLIF(TRIM(${field}), ''),
                        'Unknown'
                    ) AS category,

                    COUNT(*)::INTEGER AS sessions,

                    COUNT(DISTINCT visitor_id)
                        ::INTEGER AS unique_visitors,

                    COALESCE(
                        ROUND(
                            AVG(
                                EXTRACT(
                                    EPOCH FROM
                                    (last_activity - started_at)
                                )
                            )
                        ),
                        0
                    )::INTEGER AS avg_session_duration

                FROM analytics.sessions

                WHERE started_at >= (
                    SELECT start_date FROM bounds
                )

                AND started_at <= NOW()

                GROUP BY 1

            )

            SELECT

                category,

                sessions,

                unique_visitors,

                avg_session_duration,

                ROUND(
                    sessions * 100.0 /
                    NULLIF(SUM(sessions) OVER (), 0),
                    2
                )::DOUBLE PRECISION AS percentage

            FROM technical_stats

            ORDER BY sessions DESC, category ASC

        `, [days]);

        return res.status(200).json(result.rows);

    } catch (error) {

        console.error(
            "Technical analytics error:",
            error
        );

        return res.status(500).json({
            message: "Analytics database error"
        });
    }
}

router.get("/api/v1/analytics/clicks", async (req, res) => {

    const days = Number(req.query.days ?? 7);

    if (
        !Number.isInteger(days) ||
        ![7, 14, 30, 90].includes(days)
    ) {
        return res.status(400).json({
            message: "Invalid period"
        });
    }

    try {

        const result = await db.query(`

            WITH bounds AS (

                SELECT (
                    (
                        NOW() AT TIME ZONE 'Europe/Kyiv'
                    )::DATE - ($1::INTEGER - 1)
                )::TIMESTAMP
                    AT TIME ZONE 'Europe/Kyiv'
                    AS start_date

            ),

            click_stats AS (

                SELECT

                    e.event_data->>'button_id'
                        AS button_id,

                    e.page_url,

                    COUNT(*)::INTEGER
                        AS total_clicks,

                    COUNT(DISTINCT s.visitor_id)
                        ::INTEGER AS unique_visitors,

                    COUNT(DISTINCT e.session_id)
                        ::INTEGER AS unique_sessions

                FROM analytics.events e

                JOIN analytics.sessions s
                    ON e.session_id = s.session_id

                WHERE e.event_type = 'button_click'

                AND e.event_time >= (
                    SELECT start_date FROM bounds
                )

                AND e.event_time <= NOW()

                AND NULLIF(
                    TRIM(e.event_data->>'button_id'),
                    ''
                ) IS NOT NULL

                GROUP BY
                    e.event_data->>'button_id',
                    e.page_url

            )

            SELECT

                button_id,

                page_url,

                total_clicks,

                unique_visitors,

                unique_sessions,

                ROUND(
                    total_clicks * 100.0 /
                    NULLIF(
                        SUM(total_clicks) OVER (),
                        0
                    ),
                    2
                )::DOUBLE PRECISION AS percentage

            FROM click_stats

            ORDER BY
                total_clicks DESC,
                button_id ASC,
                page_url ASC

        `, [days]);

        return res.status(200).json(result.rows);

    } catch (error) {

        console.error("Analytics clicks error:", error);

        return res.status(500).json({
            message: "Analytics database error"
        });
    }
});

router.get("/api/v1/analytics/scroll", async (req, res) => {

    const days = Number(req.query.days ?? 7);

    if (
        !Number.isInteger(days) ||
        ![7, 14, 30, 90].includes(days)
    ) {
        return res.status(400).json({
            message: "Invalid period"
        });
    }

    try {

        const result = await db.query(`

            WITH bounds AS (

                SELECT (
                    (
                        NOW() AT TIME ZONE 'Europe/Kyiv'
                    )::DATE - ($1::INTEGER - 1)
                )::TIMESTAMP
                    AT TIME ZONE 'Europe/Kyiv'
                    AS start_date

            ),

            filtered_events AS (

                SELECT

                    e.page_url,
                    e.event_type,
                    e.event_data,
                    e.session_id,
                    s.visitor_id

                FROM analytics.events e

                JOIN analytics.sessions s
                    ON e.session_id = s.session_id

                WHERE e.event_time >= (
                    SELECT start_date FROM bounds
                )

                AND e.event_time <= NOW()

                AND e.event_type IN (
                    'page_view',
                    'scroll_depth'
                )

            ),

            page_visitors AS (

                SELECT DISTINCT

                    page_url,
                    visitor_id

                FROM filtered_events

                WHERE event_type = 'page_view'

            ),

            page_stats AS (

                SELECT

                    page_url,

                    COUNT(*)::INTEGER AS page_visitors

                FROM page_visitors

                GROUP BY page_url

            ),

            scroll_stats AS (

                SELECT

                    e.page_url,

                    (e.event_data->>'depth_percent')
                        ::INTEGER AS depth_percent,

                    COUNT(*)::INTEGER
                        AS total_reaches,

                    COUNT(DISTINCT e.visitor_id)
                        ::INTEGER AS unique_visitors,

                    COUNT(DISTINCT e.session_id)
                        ::INTEGER AS unique_sessions

                FROM filtered_events e

                JOIN page_visitors p
                    ON e.page_url = p.page_url
                    AND e.visitor_id = p.visitor_id

                WHERE e.event_type = 'scroll_depth'

                AND e.event_data->>'depth_percent'
                    IN ('25', '50', '75', '100')

                GROUP BY 1, 2

            ),

            thresholds AS (

                SELECT UNNEST(
                    ARRAY[25, 50, 75, 100]
                ) AS depth_percent

            )

            SELECT

                p.page_url,

                t.depth_percent,

                COALESCE(s.total_reaches, 0)
                    AS total_reaches,

                COALESCE(s.unique_visitors, 0)
                    AS unique_visitors,

                COALESCE(s.unique_sessions, 0)
                    AS unique_sessions,

                p.page_visitors,

                COALESCE(
                    ROUND(
                        COALESCE(s.unique_visitors, 0)
                        * 100.0 /
                        NULLIF(p.page_visitors, 0),
                        2
                    ),
                    0
                )::DOUBLE PRECISION AS reach_percentage

            FROM page_stats p

            CROSS JOIN thresholds t

            LEFT JOIN scroll_stats s
                ON p.page_url = s.page_url
                AND t.depth_percent = s.depth_percent

            ORDER BY
                p.page_url ASC,
                t.depth_percent ASC

        `, [days]);

        return res.status(200).json(result.rows);

    } catch (error) {

        console.error("Analytics scroll error:", error);

        return res.status(500).json({
            message: "Analytics database error"
        });
    }
});

router.get(
    "/api/v1/analytics/devices",
    async (req, res) => {

        return getTechnicalStats(
            req,
            res,
            "device_type"
        );
    }
);

router.get(
    "/api/v1/analytics/browsers",
    async (req, res) => {

        return getTechnicalStats(
            req,
            res,
            "browser"
        );
    }
);

router.get(
    "/api/v1/analytics/os",
    async (req, res) => {

        return getTechnicalStats(
            req,
            res,
            "operating_system"
        );
    }
);

module.exports = router;