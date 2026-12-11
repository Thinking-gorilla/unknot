#!/usr/bin/env node
import { createInterface } from "node:readline";
import { run } from "./commands.js";

/** 입력을 화면에 보이지 않게 한 줄 읽는다. 터미널이 아니면(파이프) 그대로 읽는다. */
function prompt(question: string) {
  return new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY ?? false });
    const muted = rl as unknown as { _writeToOutput?: (text: string) => void };
    process.stderr.write(question);
    if (process.stdin.isTTY) muted._writeToOutput = () => undefined;
    rl.question("", (answer) => {
      rl.close();
      if (process.stdin.isTTY) process.stderr.write("\n");
      resolve(answer);
    });
  });
}

const code = await run(process.argv.slice(2), {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  prompt,
});
process.exitCode = code;
