import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

/**
 * 서버 주소와 토큰 저장(API 명세 10.4).
 * 토큰은 운영체제 보안 저장소(macOS 키체인, Linux Secret Service)에 두고, 쓸 수 없으면 권한 600 파일에 둔다.
 * UNKNOT_CONFIG_DIR 로 설정 폴더를, UNKNOT_KEYCHAIN=off 로 보안 저장소 사용 여부를 바꿀 수 있다(시험·자동화).
 */
const SERVICE = "unknot-cli";

export const configDir = () => process.env.UNKNOT_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "unknot");
const configFile = () => join(configDir(), "config.json");
const credentialFile = () => join(configDir(), "credentials.json");
const agentFile = () => join(configDir(), "agents.json");

type Config = { server?: string };

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writePrivate(file: string, value: unknown) {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/**
 * 로컬 에이전트의 장치 ID. 같은 서버·저장소·토큰이면 다시 시작해도 같은 값을 쓴다(서버에 실행기 행이 계속 늘지 않게).
 * 토큰이 바뀌면 새 값을 만든다. 서버가 장치를 사용자와 토큰에 묶기 때문이다. 파일에는 세 값의 해시만 둔다.
 */
export function deviceIdFor(server: string, root: string, token: string) {
  const key = createHash("sha256").update([server, root, token].join("\n")).digest("hex");
  const all = readJson<Record<string, string>>(agentFile(), {});
  if (/^[0-9a-f-]{36}$/.test(all[key] ?? "")) return all[key];
  const id = randomUUID();
  try {
    writePrivate(agentFile(), { ...all, [key]: id });
  } catch {
    /* 설정 폴더에 쓸 수 없으면 이번 실행에서만 쓴다 */
  }
  return id;
}

/** 서버마다 등록한 저장소 폴더와 검증 명령(코드·상태 정의서 21.4). 경로는 이 PC에만 둔다. */
export type SavedFolder = { path: string; verify?: string[] };
const folderFile = () => join(configDir(), "folders.json");
export function readFolders(server: string): SavedFolder[] {
  const saved = readJson<Record<string, unknown>>(folderFile(), {})[server];
  return Array.isArray(saved) ? saved.filter((item): item is SavedFolder => typeof item?.path === "string" &&
    (item.verify === undefined || (Array.isArray(item.verify) && item.verify.length > 0 && item.verify.every((part: unknown) => typeof part === "string")))) : [];
}
export const writeFolders = (server: string, folders: SavedFolder[]) =>
  writePrivate(folderFile(), { ...readJson<Record<string, unknown>>(folderFile(), {}), [server]: folders });

export const readConfig = () => readJson<Config>(configFile(), {});
export const writeConfig = (config: Config) => writePrivate(configFile(), config);

type Keychain = { save(server: string, token: string): void; load(server: string): string | null; remove(server: string): void };

function systemKeychain(): Keychain | null {
  if (process.env.UNKNOT_KEYCHAIN === "off") return null;
  const quiet = { stdio: ["pipe", "pipe", "ignore"] as ["pipe", "pipe", "ignore"] };
  try {
    if (platform() === "darwin") {
      execFileSync("security", ["help"], quiet);
      return {
        // 키체인 도구는 값을 인자로 받는다. 같은 계정의 프로세스에만 잠깐 보인다.
        save: (server, token) => void execFileSync("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", server, "-w", token], quiet),
        load: (server) => {
          try {
            return execFileSync("security", ["find-generic-password", "-s", SERVICE, "-a", server, "-w"], quiet).toString().trim() || null;
          } catch {
            return null;
          }
        },
        remove: (server) => {
          try {
            execFileSync("security", ["delete-generic-password", "-s", SERVICE, "-a", server], quiet);
          } catch {
            /* 없으면 그대로 */
          }
        },
      };
    }
    if (platform() === "linux") {
      execFileSync("secret-tool", ["--version"], quiet);
      return {
        save: (server, token) => void execFileSync("secret-tool", ["store", "--label=unknot", "service", SERVICE, "server", server], { ...quiet, input: token }),
        load: (server) => {
          try {
            return execFileSync("secret-tool", ["lookup", "service", SERVICE, "server", server], quiet).toString().trim() || null;
          } catch {
            return null;
          }
        },
        remove: (server) => {
          try {
            execFileSync("secret-tool", ["clear", "service", SERVICE, "server", server], quiet);
          } catch {
            /* 없으면 그대로 */
          }
        },
      };
    }
  } catch {
    return null;
  }
  return null;
}

/** 토큰을 저장하고 어디에 두었는지 알려 준다. */
export function saveToken(server: string, token: string): "keychain" | "file" {
  const keychain = systemKeychain();
  if (keychain) {
    try {
      keychain.save(server, token);
      removeFileToken(server);
      return "keychain";
    } catch {
      /* 파일로 */
    }
  }
  const all = readJson<Record<string, string>>(credentialFile(), {});
  all[server] = token;
  writePrivate(credentialFile(), all);
  return "file";
}

function removeFileToken(server: string) {
  if (!existsSync(credentialFile())) return;
  const all = readJson<Record<string, string>>(credentialFile(), {});
  delete all[server];
  if (Object.keys(all).length) writePrivate(credentialFile(), all);
  else rmSync(credentialFile(), { force: true });
}

/** 환경 변수 UNKNOT_TOKEN 이 먼저다. */
export function loadToken(server: string) {
  if (process.env.UNKNOT_TOKEN) return process.env.UNKNOT_TOKEN;
  return systemKeychain()?.load(server) ?? readJson<Record<string, string>>(credentialFile(), {})[server] ?? null;
}

export function removeToken(server: string) {
  systemKeychain()?.remove(server);
  removeFileToken(server);
}
