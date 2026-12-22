// One place for where the app keeps its own files. Default: node/data (next to the code, so the folder is self-contained).
// Set ALGOTRADEBOT_DATA to use another folder.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.ALGOTRADEBOT_DATA ? path.resolve(process.env.ALGOTRADEBOT_DATA) : path.join(APP_DIR, "data");
