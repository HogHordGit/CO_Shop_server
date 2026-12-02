
const db = require("../DB/db");


// Allowed analytics periods

const ALLOWED_PERIODS = [7, 14, 30, 90];


// Convert PostgreSQL numeric values

function normalizeRows(rows) {

    return rows.map(row => {

        const result = {};

        for (const [key, value] of Object.entries(row)) {

            if (
                typeof value === "string" &&
                /^(total_|avg_|unique_|page_views$|product_views$|sessions$|visitors$|percentage$|depth_percent$)/.test(key) &&
                value.trim() !== "" &&
                Number.isFinite(Number(value))
            ) {

                result[key] = Number(value);

            } else {

                result[key] = value;
            }
        }

        return result;
    });
}


// Get website analytics context

async function getAnalyticsContext(days = 7) {

    if (!ALLOWED_PERIODS.includes(days)) {

        throw new Error("Invalid analytics period");
    }


    const client = await db.connect();

    try {

        await client.query(
            "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        );


        // Define calendar period

        const periodResult = await client.query(`

            SELECT

                (
                    (
                        (NOW() AT TIME ZONE 'Europe/Kyiv')::date
                        - ($1::integer - 1)
                    )::timestamp
                    AT TIME ZONE 'Europe/Kyiv'
                ) AS period_start,

                NOW() AS period_end

        `, [days]);


        const period = periodResult.rows[0];

        const params = [
            period.period_start,
            period.period_end
        ];


        // General analytics summary

        const summaryResult = await client.query(`

            WITH filtered_events AS (

                SELECT *
                FROM analytics.events

                WHERE event_time >= $1
                  AND event_time <= $2

            ),

            filtered_sessions AS (

                SELECT *
                FROM analytics.sessions

                WHERE started_at >= $1
                  AND started_at <= $2

            )

            SELECT

                (
                    SELECT COUNT(DISTINCT s.visitor_id)

                    FROM filtered_events e

                    JOIN analytics.sessions s
                      ON s.session_id = e.session_id

                )::integer AS total_visitors,


                (
                    SELECT COUNT(*)
                    FROM filtered_sessions

                )::integer AS total_sessions,


                COUNT(*) FILTER (
                    WHERE event_type = 'page_view'
                )::integer AS total_page_views,


                COUNT(*) FILTER (
                    WHERE event_type = 'product_view'
                )::integer AS total_product_views,


                COUNT(*) FILTER (
                    WHERE event_type = 'button_click'
                )::integer AS total_button_clicks,


                COALESCE((

                    SELECT ROUND(AVG(
                        EXTRACT(EPOCH FROM (
                            LEAST(last_activity, $2::timestamptz)
                            - started_at
                        ))
                    ))

                    FROM filtered_sessions

                ), 0)::integer AS avg_session_duration,


                COALESCE(

                    ROUND(AVG(

                        CASE
                            WHEN event_type = 'page_duration'

                            THEN (
                                event_data->>'duration_ms'
                            )::numeric / 1000

                        END

                    )), 0

                )::integer AS avg_page_duration,


                COALESCE(

                    ROUND(AVG(

                        CASE
                            WHEN event_type = 'product_duration'

                            THEN (
                                event_data->>'duration_ms'
                            )::numeric / 1000

                        END

                    )), 0

                )::integer AS avg_product_duration


            FROM filtered_events

        `, params);


        // Daily traffic statistics

        const trafficResult = await client.query(`

            WITH dates AS (

                SELECT generate_series(

                    ($1::timestamptz
                        AT TIME ZONE 'Europe/Kyiv')::date,

                    ($2::timestamptz
                        AT TIME ZONE 'Europe/Kyiv')::date,

                    INTERVAL '1 day'

                )::date AS day

            ),

            daily_events AS (

                SELECT

                    (e.event_time AT TIME ZONE
                        'Europe/Kyiv')::date AS day,

                    COUNT(DISTINCT s.visitor_id)
                        AS visitors,

                    COUNT(*) FILTER (
                        WHERE e.event_type = 'page_view'
                    ) AS page_views,

                    COUNT(*) FILTER (
                        WHERE e.event_type = 'product_view'
                    ) AS product_views,

                    COUNT(*) FILTER (
                        WHERE e.event_type = 'button_click'
                    ) AS button_clicks

                FROM analytics.events e

                JOIN analytics.sessions s
                  ON s.session_id = e.session_id

                WHERE e.event_time >= $1
                  AND e.event_time <= $2

                GROUP BY 1

            ),

            daily_sessions AS (

                SELECT

                    (started_at AT TIME ZONE
                        'Europe/Kyiv')::date AS day,

                    COUNT(*) AS sessions

                FROM analytics.sessions

                WHERE started_at >= $1
                  AND started_at <= $2

                GROUP BY 1

            )

            SELECT

                TO_CHAR(d.day, 'YYYY-MM-DD') AS date,

                COALESCE(e.visitors, 0)::integer
                    AS visitors,

                COALESCE(s.sessions, 0)::integer
                    AS sessions,

                COALESCE(e.page_views, 0)::integer
                    AS page_views,

                COALESCE(e.product_views, 0)::integer
                    AS product_views,

                COALESCE(e.button_clicks, 0)::integer
                    AS total_button_clicks

            FROM dates d

            LEFT JOIN daily_events e
              ON e.day = d.day

            LEFT JOIN daily_sessions s
              ON s.day = d.day

            ORDER BY d.day

        `, params);


        // Product analytics

        const productsResult = await client.query(`

            SELECT

                c.id AS product_id,

                c.name AS product_name,

                COUNT(e.event_id) FILTER (
                    WHERE e.event_type = 'product_view'
                )::integer AS product_views,

                COUNT(DISTINCT s.visitor_id) FILTER (
                    WHERE e.event_type = 'product_view'
                )::integer AS unique_visitors,

                COALESCE(

                    ROUND(AVG(

                        CASE
                            WHEN e.event_type = 'product_duration'

                            THEN (
                                e.event_data->>'duration_ms'
                            )::numeric / 1000

                        END

                    )), 0

                )::integer AS avg_duration

            FROM acc.clothes c

            LEFT JOIN analytics.events e
              ON e.product_id = c.id
             AND e.event_time >= $1
             AND e.event_time <= $2
             AND e.event_type IN (
                 'product_view',
                 'product_duration'
             )

            LEFT JOIN analytics.sessions s
              ON s.session_id = e.session_id

            GROUP BY c.id, c.name

            ORDER BY product_views DESC, c.id

        `, params);


        // Page analytics

        const pagesResult = await client.query(`

            SELECT

                e.page_url,

                COUNT(*) FILTER (
                    WHERE e.event_type = 'page_view'
                )::integer AS page_views,

                COUNT(DISTINCT s.visitor_id) FILTER (
                    WHERE e.event_type = 'page_view'
                )::integer AS unique_visitors,

                COUNT(*) FILTER (
                    WHERE e.event_type = 'button_click'
                )::integer AS total_button_clicks,

                COALESCE(

                    ROUND(AVG(

                        CASE
                            WHEN e.event_type = 'page_duration'

                            THEN (
                                e.event_data->>'duration_ms'
                            )::numeric / 1000

                        END

                    )), 0

                )::integer AS avg_duration

            FROM analytics.events e

            JOIN analytics.sessions s
              ON s.session_id = e.session_id

            WHERE e.event_time >= $1
              AND e.event_time <= $2

              AND e.event_type IN (
                  'page_view',
                  'page_duration',
                  'button_click'
              )

            GROUP BY e.page_url

            ORDER BY page_views DESC, e.page_url

            LIMIT 30

        `, params);


        // Technical analytics

        async function getTechnicalAnalytics(column) {

            const allowedColumns = [

                "device_type",
                "browser",
                "operating_system"
            ];

            if (!allowedColumns.includes(column)) {

                throw new Error(
                    "Invalid technical analytics column"
                );
            }


            const result = await client.query(`

                SELECT

                    COALESCE(
                        NULLIF(${column}, ''),
                        'Unknown'
                    ) AS category,

                    COUNT(*)::integer AS sessions,

                    COUNT(DISTINCT visitor_id)
                        ::integer AS unique_visitors,

                    ROUND(

                        COUNT(*) * 100.0 /
                        NULLIF(SUM(COUNT(*)) OVER (), 0),

                        2

                    ) AS percentage

                FROM analytics.sessions

                WHERE started_at >= $1
                  AND started_at <= $2

                GROUP BY 1

                ORDER BY sessions DESC

            `, params);

            return normalizeRows(result.rows);
        }


        const devices =
            await getTechnicalAnalytics("device_type");

        const browsers =
            await getTechnicalAnalytics("browser");

        const operatingSystems =
            await getTechnicalAnalytics("operating_system");


        // Button click analytics

        const clicksResult = await client.query(`

            SELECT

                e.event_data->>'button_id'
                    AS button_id,

                e.page_url,

                COUNT(*)::integer AS total_clicks,

                COUNT(DISTINCT s.visitor_id)
                    ::integer AS unique_visitors

            FROM analytics.events e

            JOIN analytics.sessions s
              ON s.session_id = e.session_id

            WHERE e.event_type = 'button_click'

              AND e.event_time >= $1
              AND e.event_time <= $2

            GROUP BY 1, 2

            ORDER BY total_clicks DESC

            LIMIT 30

        `, params);


        // Scroll depth analytics

        const scrollResult = await client.query(`

            WITH page_visitors AS (

                SELECT DISTINCT

                    e.page_url,

                    s.visitor_id

                FROM analytics.events e

                JOIN analytics.sessions s
                  ON s.session_id = e.session_id

                WHERE e.event_type = 'page_view'

                  AND e.event_time >= $1
                  AND e.event_time <= $2

            ),

            page_totals AS (

                SELECT

                    page_url,

                    COUNT(*) AS total_visitors

                FROM page_visitors

                GROUP BY page_url

            ),

            scroll_events AS (

                SELECT

                    e.page_url,

                    (e.event_data->>'depth_percent')
                        ::integer AS depth_percent,

                    COUNT(DISTINCT s.visitor_id)
                        AS unique_visitors

                FROM analytics.events e

                JOIN analytics.sessions s
                  ON s.session_id = e.session_id

                JOIN page_visitors pv
                  ON pv.page_url = e.page_url
                 AND pv.visitor_id = s.visitor_id

                WHERE e.event_type = 'scroll_depth'

                  AND e.event_time >= $1
                  AND e.event_time <= $2

                GROUP BY 1, 2

            )

            SELECT

                p.page_url,

                d.depth_percent,

                p.total_visitors::integer
                    AS total_page_visitors,

                COALESCE(s.unique_visitors, 0)
                    ::integer AS unique_visitors,

                ROUND(

                    COALESCE(s.unique_visitors, 0)
                        * 100.0 /

                    NULLIF(p.total_visitors, 0),

                    2

                ) AS percentage

            FROM page_totals p

            CROSS JOIN (
                VALUES (25), (50), (75), (100)
            ) AS d(depth_percent)

            LEFT JOIN scroll_events s
              ON s.page_url = p.page_url
             AND s.depth_percent = d.depth_percent

            ORDER BY p.total_visitors DESC,
                     p.page_url,
                     d.depth_percent

            LIMIT 120

        `, params);


        // Prepare aggregated context

        const summary = summaryResult.rows[0];

        const products =
            normalizeRows(productsResult.rows);


        const context = {

            period: {

                days: days,

                start: period.period_start,

                end: period.period_end,

                timezone: "Europe/Kyiv"
            },


            metadata: {

                duration_unit: "seconds",

                data_source: "PostgreSQL",

                current_day_is_incomplete: true,

                purchase_tracking_available: false,

                cart_tracking_available: false,

                search_tracking_available: false
            },


            summary: summary,


            traffic: normalizeRows(
                trafficResult.rows
            ),


            products: {

                total_products: products.length,

                products_without_views:
                products.filter(
                    p => p.product_views === 0
                ).length,

                most_viewed: products
                    .filter(p => p.product_views > 0)
                    .slice(0, 10),

                least_viewed: [...products]
                    .sort(
                        (a, b) =>
                            a.product_views -
                            b.product_views
                    )
                    .slice(0, 10)
            },


            pages: normalizeRows(
                pagesResult.rows
            ),


            technical: {

                devices: devices,

                browsers: browsers,

                operating_systems: operatingSystems
            },


            clicks: normalizeRows(
                clicksResult.rows
            ),


            scroll: normalizeRows(
                scrollResult.rows
            )
        };


        await client.query("COMMIT");

        return context;


    } catch (error) {

        await client.query("ROLLBACK").catch(() => {});

        throw error;

    } finally {

        client.release();
    }
}


module.exports = {

    getAnalyticsContext
};
