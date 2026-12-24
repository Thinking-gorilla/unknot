import { createInterface } from "node:readline";

/** 한 줄 읽는다. hidden이면 입력을 화면에 보이지 않게 한다. 터미널이 아니면(파이프) 그대로 읽는다. */
export function prompt(question: string, hidden = true) {
  return new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY ?? false });
    if (hidden) process.stderr.write(question);
    if (hidden && process.stdin.isTTY) (rl as unknown as { _writeToOutput?: (text: string) => void })._writeToOutput = () => undefined;
    rl.question(hidden ? "" : question, (answer) => {
      rl.close();
      if (hidden && process.stdin.isTTY) process.stderr.write("\n");
      resolve(answer);
    });
  });
}
