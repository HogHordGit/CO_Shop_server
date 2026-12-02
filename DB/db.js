// Postgresql connection and pool
const path = require("path");

require("dotenv").config({
    path: path.resolve(__dirname, "../.env")
});

const { Pool } = require("pg");

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    max: 10
});

pool.connect((err, connection) => {
    if (err) throw err;
    console.log(`Connected to PosgreSQL DB successfull!`);
    connection.release();
})

module.exports = pool;