#!/usr/bin/env node
import { run } from "./commands.js";
import { prompt } from "./prompt.js";

const code = await run(process.argv.slice(2), {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  prompt: (question) => prompt(question),
});
process.exitCode = code;
