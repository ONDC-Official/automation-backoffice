import express from "express";
import routes from "./routes/index";
import { RedisService } from "@ondc/ondc-automation-cache-lib";
import cookieParser from "cookie-parser";
// import redisClient from './config/redisConfig'; // Import the Redis client
import session from "express-session";
import requestlog from "./middleware/requestLog";
import responseLog from "./middleware/responseLog";
import cors from "cors";
import { requireSecret } from "./utils/secrets";
const RedisStore = require("connect-redis").default;

const app = express();

// Select and use database 0
RedisService.useDb(0);

// Log Redis connection status
// redisClient.on('connect', () => {
//     console.log('Redis client connected');
// });

// redisClient.on('error', (err) => {
//     console.error('Redis connection error:', err);
// });

let redisStore = new RedisStore({
  client: RedisService,
});

app.use(
  session({
    store: redisStore,
    secret: requireSecret("SESSION_SECRET", "your-secret"),
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === "production", // For production, set to true
      maxAge: 24 * 60 * 60 * 1000, // 1 day expiration
    },
  })
);

app.use(cors());
app.use(express.json());
// Middleware to parse cookies
app.use(cookieParser());
app.use(requestlog);
app.use(responseLog);

app.use(routes);

export default app;
