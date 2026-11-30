const jwt = require("jsonwebtoken");
const db = require("../DB/db");

async function adminAuthMiddleware(req, res, next) {

    const authorization = req.headers.authorization;

    if (!authorization) {
        return res.status(401).json({
            message: "Authorization token is required"
        });
    }

    const parts = authorization.trim().split(/\s+/);

    if (
        parts.length !== 2 ||
        parts[0].toLowerCase() !== "bearer"
    ) {
        return res.status(401).json({
            message: "Invalid authorization format"
        });
    }

    const token = parts[1];

    let decoded;

    try {

        decoded = jwt.verify(
            token,
            process.env.ADMIN_JWT_SECRET,
            {
                algorithms: ["HS256"]
            }
        );

    } catch (error) {

        return res.status(401).json({
            message: "Invalid or expired token"
        });
    }

    if (
        !decoded ||
        decoded.role !== "admin" ||
        !Number.isInteger(decoded.id) ||
        typeof decoded.login !== "string"
    ) {
        return res.status(403).json({
            message: "Administrator access required"
        });
    }

    try {

        const result = await db.query(`

            SELECT id, login

            FROM acc.admins

            WHERE id = $1
            AND login = $2

        `, [
            decoded.id,
            decoded.login
        ]);

        if (result.rowCount === 0) {

            return res.status(403).json({
                message: "Administrator not found"
            });
        }

        req.admin = result.rows[0];

        return next();

    } catch (error) {

        console.error(
            "Administrator authorization error:",
            error
        );

        return res.status(500).json({
            message: "Authorization server error"
        });
    }
}

module.exports = adminAuthMiddleware;