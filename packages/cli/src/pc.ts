import { createLoop, type Loop } from "./agent-loop.js";
import { chooseFolder, commandsFor, commandText, inspect, search } from "./folders.js";
import { mask } from "./shared/mask.js";
import { MAX_FOLDERS, type FoundFolder, type Identity, type PcAnswer, type PcFolder, type PcInfo, type PcRequest, type PcSync } from "./shared/protocol.js";
import type { SavedFolder } from "./store.js";

/** 등록한 폴더 하나. repo가 비어 있으면 error에 이유가 있다. */
export type Folder = { deviceId: string; path: string; repo?: string; error?: string; verify?: string[]; commands: string[][] };
export type FolderLoop = Pick<ReturnType<typeof createLoop>, "runJob" | "stop"> & { fetch: () => Promise<unknown> };
type Options = {
  name: string; qa: boolean; tools: Identity["tools"];
  sync: (body: { info: PcInfo; working?: string; answer?: PcAnswer }) => Promise<PcSync & { outdated?: boolean }>;
  deviceId: (path: string) => string;
  /** 폴더에서 작업 하나를 받아 실행하는 부분. */
  open: (current: () => Folder, info: () => Identity) => FolderLoop;
  saved: SavedFolder[];
  save: (folders: SavedFolder[]) => void;
  choose?: typeof chooseFolder;
  discover?: () => Promise<Identity["tools"]>;
  print?: (text: string) => void;
  now?: () => number;
  timing?: Loop["timing"];
};
const OFFER_MS = 15 * 60_000;
const text = (error: unknown) => mask(error instanceof Error && error.message ? error.message.split("\n")[0] : "요청을 처리하지 못했습니다.").slice(0, 300);

/** PC 한 대. 폴더 목록을 관리하고 웹의 요청을 처리하며, 작업이 온 폴더만 실행한다(코드·상태 정의서 21.4). */
export async function createPc(options: Options) {
  const { print = console.log, now = Date.now, choose = chooseFolder } = options;
  let tools = options.tools, checked = now();
  let folders: Folder[] = [];
  // 이 PC에서 방금 고른 폴더에서 찾은 것. 등록은 여기 있는 경로만 받는다.
  let offered: { at: number; found: FoundFolder[] } = { at: 0, found: [] };
  let working: { id: string; cancel: AbortController } | undefined;
  let answer: PcAnswer | undefined;
  const loops = new Map<string, { loop: FolderLoop; job?: Promise<unknown> }>();

  async function load({ path, verify }: SavedFolder): Promise<Folder> {
    const folder: Folder = { deviceId: options.deviceId(path), path, verify, commands: [] };
    try {
      const place = await inspect(path);
      if (place.path !== path) throw Error("폴더 위치가 바뀌었습니다. 다시 찾아 등록하세요.");
      return { ...folder, repo: place.repo, commands: await commandsFor(path) };
    } catch (error) { return { ...folder, error: text(error) }; }
  }
  const save = () => options.save(folders.map(({ path, verify }) => ({ path, verify })));
  const usable = () => folders.filter((folder): folder is Folder & { repo: string } => !!folder.repo && !folder.error);
  const same = (a = "", b = "") => a.toLowerCase() === b.toLowerCase();
  const busy = (folder: Folder) => !!loops.get(folder.deviceId)?.job;
  const free = (folder: Folder) => { if (busy(folder)) throw Error("이 폴더에서 작업을 실행 중입니다. 끝난 뒤 다시 시도하세요."); };
  const wire = (folder: Folder): PcFolder => ({ deviceId: folder.deviceId, path: folder.path, repo: folder.repo, error: folder.error,
    verify: folder.verify && commandText(folder.verify).slice(0, 200), commands: folder.commands.map(commandText) });
  const info = (): PcInfo => ({ name: options.name, qa: options.qa, tools, folders: folders.map(wire) });
  const identityOf = (folder: Folder): Identity => ({ name: options.name, repo: folder.repo!, path: folder.path, verify: !!folder.verify, qa: options.qa, tools,
    related: usable().filter((other) => other.deviceId !== folder.deviceId).map(({ repo }) => repo) });

  /** 명령 글자를 이 폴더에서 찾은 명령으로 바꾼다. 없는 명령은 받지 않는다. */
  async function pick(path: string, verify: string | null) {
    if (verify === null) return undefined;
    const argv = (await commandsFor(path)).find((command) => commandText(command) === verify);
    if (!argv) throw Error("이 폴더에서 찾은 검증 명령이 아닙니다. 다시 고르세요.");
    return argv;
  }
  const registered = (path: string) => {
    const folder = folders.find((item) => item.path === path);
    if (!folder) throw Error("등록한 폴더가 아닙니다.");
    free(folder);
    return folder;
  };

  async function add(items: { path: string; verify: string | null }[], signal?: AbortSignal) {
    let next = folders;
    for (const { path, verify } of items) {
      const added = await load({ path, verify: await pick(path, verify) });
      if (added.error) throw Error(path + ": " + added.error);
      const replaced = next.filter((item) => item.path === path || same(item.repo, added.repo));
      replaced.forEach(free);
      next = [...next.filter((item) => !replaced.includes(item)), added];
    }
    if (next.length > MAX_FOLDERS) throw Error("폴더는 " + MAX_FOLDERS + "개까지 등록할 수 있습니다.");
    signal?.throwIfAborted();
    folders = next.sort((a, b) => a.path.localeCompare(b.path));
    save();
  }

  async function handle(request: PcRequest, signal: AbortSignal): Promise<Omit<PcAnswer, "id">> {
    if (request.kind === "find") {
      print("폴더 선택 창을 띄웠습니다. 창이 보이지 않으면 다른 창 뒤를 확인하세요.");
      const path = await choose(signal);
      if (path === null) return { state: "cancelled", message: "PC에서 폴더 선택을 취소했습니다." };
      const result = await search(path);
      signal.throwIfAborted();
      if (!result.found.length) throw Error(result.limited ? "하위 항목이 너무 많습니다. 더 좁은 폴더를 고르세요." : "고른 폴더에서 GitHub 저장소를 찾지 못했습니다.");
      offered = { at: now(), found: result.found };
      return { state: "done", ...result };
    }
    if (request.kind === "add") {
      if (now() - offered.at > OFFER_MS || request.items.some(({ path }) => !offered.found.some((item) => item.path === path))) {
        throw Error("이 PC에서 고른 폴더가 아니거나 시간이 지났습니다. 다시 찾아 주세요.");
      }
      await add(request.items, signal);
      return { state: "done" };
    }
    const folder = registered(request.path);
    if (request.kind === "remove") folders = folders.filter((item) => item.deviceId !== folder.deviceId);
    else {
      const verify = await pick(folder.path, request.verify);
      folders = folders.map((item) => item.deviceId === folder.deviceId ? { ...item, verify } : item);
    }
    save();
    return { state: "done" };
  }

  function begin(id: string, request: PcRequest) {
    working?.cancel.abort();
    const cancel = new AbortController();
    const mine = working = { id, cancel };
    answer = undefined;
    void handle(request, cancel.signal).catch((error): Omit<PcAnswer, "id"> => ({ state: "failed", message: text(error) })).then((result) => {
      if (working !== mine) return;
      working = undefined;
      if (!cancel.signal.aborted) answer = { id, ...result };
    });
  }

  function run(deviceId: string) {
    const folder = usable().find((item) => item.deviceId === deviceId);
    if (!folder) return;
    let entry = loops.get(deviceId);
    if (entry?.job) return;
    if (!entry) {
      // 폴더 정보는 바뀔 수 있어 실행할 때마다 지금 값을 읽는다.
      const current = () => folders.find((item) => item.deviceId === deviceId) ?? folder;
      entry = { loop: options.open(current, () => identityOf(current())) };
      loops.set(deviceId, entry);
    }
    const started = entry;
    started.job = started.loop.fetch().then((job) => job ? started.loop.runJob(job) : undefined)
      .catch((error) => print(text(error))).finally(() => { started.job = undefined; });
  }

  folders = await Promise.all(options.saved.map(load));
  // 연결 확인의 간격, 오류 뒤 대기, 버전 확인은 작업 수신과 같은 순환을 쓴다. 작업은 폴더별 순환이 받는다.
  const poll = createLoop({
    print, timing: options.timing,
    validate: () => undefined, work: async () => undefined,
    refresh: async () => {
      if (!options.discover || now() - checked <= 60_000) return;
      checked = now();
      tools = await options.discover();
      // 옮기거나 지운 폴더를 알아챈다. 실행 중인 폴더는 건드리지 않는다.
      const before = folders;
      const fresh = await Promise.all(before.map((folder) => busy(folder) ? folder : load(folder)));
      if (folders === before) folders = fresh;
    },
    sync: async () => {
      const sent = answer;
      const doing = working;
      const result = await options.sync({ info: info(), working: doing?.id, answer: sent });
      if (result.outdated) return { outdated: true };
      if (answer === sent) answer = undefined;
      if (result.request) begin(result.request.id, result.request.request);
      else if (doing && working === doing && !result.current) {
        doing.cancel.abort();
        working = undefined;
      }
      result.ready.forEach(run);
      return {};
    },
  });

  return {
    info, add,
    async start() {
      const result = await poll.start();
      working?.cancel.abort();
      // 커밋이나 PR 게시처럼 되돌릴 수 없는 실행은 끝나기를 기다린다.
      await Promise.all([...loops.values()].map(({ job }) => job));
      return result;
    },
    stop() {
      poll.stop();
      for (const { loop } of loops.values()) loop.stop();
    },
  };
}
