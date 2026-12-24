import { afterEach, describe, expect, it, vi } from "vitest";
import { closeOnShutdown } from "@/server/services/staff-events";

describe("종료 신호", () => {
  const keep = () => undefined;
  afterEach(() => {
    process.removeListener("SIGTERM", keep);
    vi.restoreAllMocks();
  });

  it("스트림을 닫고, 종료를 맡은 처리기가 없을 때만 스스로 끝낸다", () => {
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    const others = process.listeners("SIGTERM");
    process.removeAllListeners("SIGTERM");
    const interrupts = process.listeners("SIGINT");
    try {
      const hub = { shutdown: vi.fn() };
      process.on("SIGTERM", keep);
      closeOnShutdown(hub);
      process.emit("SIGTERM");
      expect(hub.shutdown).toHaveBeenCalledTimes(1);
      expect(kill).not.toHaveBeenCalled();

      process.removeListener("SIGTERM", keep);
      closeOnShutdown(hub);
      process.emit("SIGTERM");
      expect(hub.shutdown).toHaveBeenCalledTimes(2);
      expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
    } finally {
      for (const listener of process.listeners("SIGINT")) if (!interrupts.includes(listener)) process.removeListener("SIGINT", listener);
      for (const listener of others) process.on("SIGTERM", listener);
    }
  });
});
