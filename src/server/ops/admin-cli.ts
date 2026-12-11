import "dotenv/config";
import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { createDatabase } from "../db/client";
import { createQueue } from "../integrations/queue";
import { bootstrapAdmin, OpsError, recoverAdmin } from "./admin";

const USAGE = `사용: admin <명령>
  bootstrap   첫 관리자(와 조직)를 만든다
  recover     로그인할 수 없게 된 관리자의 비밀번호를 다시 정한다
비밀번호는 실행 중에 묻는다. 명령 인자나 환경 값으로는 받지 않는다.`;

async function ask(question: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** 화면에 보이지 않게 입력받는다. 터미널이 아니면(파이프) 거절한다. */
function askHidden(question: string) {
  if (!process.stdin.isTTY) throw new OpsError("비밀번호는 터미널에서 직접 입력해야 합니다. 컨테이너에서는 -it 로 실행하세요.");
  return new Promise<string>((resolve, reject) => {
    process.stdout.write(question);
    let value = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    const done = (action: () => void) => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off("data", onData);
      process.stdout.write("\n");
      action();
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done(() => resolve(value));
        if (ch === "\u0003") return done(() => reject(new OpsError("취소했습니다.")));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    process.stdin.on("data", onData);
  });
}

async function askPassword() {
  const first = await askHidden("새 비밀번호(10자 이상): ");
  const second = await askHidden("한 번 더: ");
  if (first !== second) throw new OpsError("두 입력이 다릅니다.");
  return first;
}

async function main() {
  const command = process.argv[2];
  if (command !== "bootstrap" && command !== "recover") {
    console.log(USAGE);
    process.exit(command ? 2 : 0);
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new OpsError("DATABASE_URL 이 필요합니다.");
  const { db, close } = createDatabase(url);
  const queue = createQueue(url);
  try {
    if (command === "bootstrap") {
      const organizationName = await ask("조직 이름: ");
      const name = await ask("관리자 이름: ");
      const email = await ask("관리자 이메일: ");
      const result = await bootstrapAdmin(db, { organizationName, name, email, password: await askPassword() });
      console.log(`관리자 ${result.email} 을(를) 만들었습니다${result.createdOrganization ? ` (조직 "${result.organization}" 도 만들었습니다)` : ""}.`);
    } else {
      const email = await ask("복구할 관리자 이메일: ");
      const reason = await ask("사유: ");
      const result = await recoverAdmin(db, queue, { email, reason, password: await askPassword(), operator: userInfo().username });
      console.log(`${result.email} 의 비밀번호를 바꾸고 세션을 끝냈습니다. 폐기한 토큰 ${result.revokedTokens}개, 알린 관리자 ${result.notified}명.`);
    }
  } finally {
    await queue.stop();
    await close();
  }
}

main().catch((error) => {
  console.error(error instanceof OpsError ? `실패: ${error.message}` : error);
  process.exit(1);
});
