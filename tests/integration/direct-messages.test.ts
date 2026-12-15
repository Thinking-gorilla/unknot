import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { GET as list, POST as create } from "@/app/api/v1/direct-messages/route";
import { GET as timeline, PATCH as read, POST as send } from "@/app/api/v1/direct-messages/[id]/route";
import { GET as people } from "@/app/api/v1/direct-messages/people/route";
import { GET as stream } from "@/app/api/v1/direct-messages/stream/route";
import { createHumanUser, createOrganization } from "@/server/services/accounts";
import { client, createTestApp } from "../helpers/app";
import { APP_URL, resetDb } from "../helpers/db";

const t = createTestApp();
const url = "/api/v1/direct-messages";
const password = "correct horse battery 9";
const names = ["alice", "bob", "charlie", "manager", "external", "member"] as const;
type Name = (typeof names)[number];
const browsers = Object.fromEntries(names.map((name, index) => [name, client({ ip: `198.51.100.${210 + index}` })])) as Record<Name, ReturnType<typeof client>>;
const ids = {} as Record<Name, string>;

beforeAll(async () => {
  await resetDb(t.db);
  const org = await createOrganization(t.db, "운영 조직");
  const other = await createOrganization(t.db, "다른 조직");
  for (const name of names) {
    const email = `${name}@dm.test`;
    const role = name === "manager" ? "admin" : name === "member" ? "member" : "agent";
    const user = await createHumanUser(t.db, { organizationId: name === "external" ? other.id : org.id, email, name, role, password });
    ids[name] = user.publicId;
    expect((await browsers[name].call(login, "POST", "/api/v1/auth/login", { body: { email, password } })).status).toBe(200);
  }
});
afterAll(() => t.close());

const start = (name: Name, recipients: Name[]) => browsers[name].call(create, "POST", url, {
  body: { recipients: recipients.map((recipient) => ids[recipient]) },
});
const get = (name: Name, id: string, q = "") => browsers[name].call(timeline, "GET", `${url}/${id}?${q}`, { params: { id } });
const sendAs = (name: Name, id: string, body: string, clientId = randomUUID()) => browsers[name].call(send, "POST", `${url}/${id}`, {
  params: { id }, body: { body, clientId },
});
const readAs = (name: Name, id: string, messageId: string) => browsers[name].call(read, "PATCH", `${url}/${id}`, { params: { id }, body: { messageId } });
const unread = (name: Name) => browsers[name].call(list, "GET", `${url}?summary=true`);

async function connect(name: Name) {
  const cancel = new AbortController();
  const cookie = [...browsers[name].jar].map(([key, value]) => `${key}=${value}`).join("; ");
  const response = await stream(new Request(`${APP_URL}${url}/stream`, { headers: { cookie }, signal: cancel.signal }));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  expect(response.headers.get("cache-control")).toContain("no-transform");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  async function event() {
    for (;;) {
      const match = buffer.indexOf("event: change\ndata: {}\n\n");
      if (match >= 0) {
        buffer = buffer.slice(match + "event: change\ndata: {}\n\n".length);
        return;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error("SSE closed before the change event");
      buffer += decoder.decode(value, { stream: true });
    }
  }
  const close = () => { cancel.abort(); void reader.cancel().catch(() => undefined); };
  try {
    // The first snapshot follows LISTEN registration, so the next write cannot race setup.
    await event();
    return { event, close };
  } catch (error) {
    close();
    throw error;
  }
}

it("동시에 같은 1:1 대화를 열어도 하나만 생성하고 접근 범위를 지킨다", async () => {
  const [first, second] = await Promise.all([start("alice", ["bob"]), start("bob", ["alice"])]);
  expect(first.status).toBe(201);
  expect(second.status).toBe(201);
  expect(first.body.id).toBe(second.body.id);
  const id = first.body.id;
  expect((await start("alice", ["external"])).status).toBe(422);
  expect((await start("alice", ["member"])).status).toBe(422);
  expect((await start("alice", ["alice"])).status).toBe(422);
  const result = await browsers.alice.call(people, "GET", `${url}/people?q=char`);
  expect(result.body.items).toEqual([{ name: "charlie", id: ids.charlie }]);

  const key = randomUUID();
  const message = await sendAs("alice", id, "결제 배포 확인", key);
  expect(message.status).toBe(201);
  expect((await sendAs("alice", id, "결제 배포 확인", key)).body.id).toBe(message.body.id);
  expect((await sendAs("alice", id, "다른 본문", key)).status).toBe(409);
  expect((await get("bob", id, "q=결제")).body.items).toHaveLength(1);
  expect((await unread("bob")).body.unreadCount).toBe(1);
  expect((await readAs("bob", id, message.body.id)).status).toBe(204);
  expect((await unread("bob")).body.unreadCount).toBe(0);
  expect((await get("alice", id)).body.items[0]).toMatchObject({ readBy: ["bob"], own: true });

  for (const outsider of ["manager", "external", "member"] as const) {
    const status = outsider === "member" ? 403 : 404;
    expect((await get(outsider, id, "q=결제")).status).toBe(status);
    expect((await sendAs(outsider, id, "보낼 수 없음")).status).toBe(status);
    expect((await readAs(outsider, id, message.body.id)).status).toBe(status);
    const privateList = await browsers[outsider].call(list, "GET", url);
    if (outsider !== "member") expect(privateList.body.items).toEqual([]);
  }
  expect((await stream(new Request(`${APP_URL}${url}/stream`))).status).toBe(401);
});

it("그룹 DM이 커밋된 뒤 참여자에게만 SSE를 보내고 재연결 시 최신 상태를 읽는다", async () => {
  const group = await start("alice", ["charlie", "bob"]);
  expect(group.status).toBe(201);
  expect((await start("charlie", ["bob", "alice"])).body.id).toBe(group.body.id);
  const id = group.body.id;

  const bob = await connect("bob");
  const manager = await connect("manager");
  try {
    const posted = await sendAs("alice", id, "그룹 DM 스트림 검증");
    expect(posted.status).toBe(201);
    await bob.event();
    expect((await get("bob", id)).body.items[0]).toMatchObject({ id: posted.body.id, body: "그룹 DM 스트림 검증" });
    expect((await unread("charlie")).body.unreadCount).toBe(1);

    const alice = await connect("alice");
    try {
      expect((await readAs("bob", id, posted.body.id)).status).toBe(204);
      await alice.event();
      expect((await get("alice", id)).body.items[0].readBy).toEqual(["bob"]);
    } finally {
      alice.close();
    }
    const seenByManager = await Promise.race([manager.event().then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 150))]);
    expect(seenByManager).toBe(false);
    bob.close();
    const offline = await sendAs("charlie", id, "다시 연결하기 전의 메시지");
    expect(offline.status).toBe(201);
    const reconnected = await connect("bob");
    try {
      expect((await get("bob", id)).body.items[0].id).toBe(offline.body.id);
      expect((await unread("bob")).body.unreadCount).toBe(1);
      expect((await readAs("bob", id, offline.body.id)).status).toBe(204);
      expect((await readAs("bob", id, posted.body.id)).status).toBe(204);
      expect((await unread("bob")).body.unreadCount).toBe(0);
    } finally {
      reconnected.close();
    }
  } finally {
    bob.close();
    manager.close();
  }
});
