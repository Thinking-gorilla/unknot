import { createRequire } from "node:module";

/** CLI 버전. package.json 한 곳에만 적는다. */
export const CLI_VERSION: string = (createRequire(import.meta.url)("../package.json") as { version: string }).version;
