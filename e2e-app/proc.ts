/** The app's processes, read from Linux's /proc: only for tests that run on Linux. */
import { readdirSync, readFileSync } from "node:fs";
import { expect } from "vitest";
import { appDataDir } from "./driver";

/** Every running process's id (those that end while being read are left out by the callers). */
export function processIds(): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .map(Number);
}

/** `read`'s answer, or undefined for a process that has ended or is not this user's. */
export function tryRead<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The running app: the one program "eighth-rank" whose data folder is this test's. */
export function appPid(): number {
  const wanted = `EIGHTH_RANK_DATA_DIR=${appDataDir()}`;
  const found = processIds().filter((pid) =>
    tryRead(
      () =>
        readFileSync(`/proc/${pid}/comm`, "utf8").trim() === "eighth-rank" &&
        readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(wanted),
    ),
  );
  expect(found, `the app with ${wanted}`).toHaveLength(1);
  return found[0] as number;
}

/** The names of a process's threads. */
export const threadNames = (pid: number): string[] =>
  readdirSync(`/proc/${pid}/task`).flatMap(
    (tid) => tryRead(() => readFileSync(`/proc/${pid}/task/${tid}/comm`, "utf8").trim()) ?? [],
  );
