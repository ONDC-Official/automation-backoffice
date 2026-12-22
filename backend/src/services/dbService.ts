import axios from "axios";
import { logError } from "../config/winstonConfig";
import { describeHttpError } from "../utils/httpError";

const DB_BASE_URL = process.env.DB_SERVICE;
const DB_KEY = process.env.DB_KEY;

export const getLogsForTransactionId = async (transactionId: string) => {
  let config = {
    method: "get",
    maxBodyLength: Infinity,
    url: `${DB_BASE_URL}payload/logs/${encodeURIComponent(transactionId)}`,
    headers: {
      "x-api-key": DB_KEY,
    },
  };

  try {
    const response = await axios.request(config);
    return response.data;
  } catch (error) {
    logError({
      message: "Failed to fetch transaction logs",
      meta: describeHttpError(error),
    });
    return undefined;
  }
};
