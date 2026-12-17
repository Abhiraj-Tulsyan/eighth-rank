import type { ChildProcess } from "node:child_process";

/** Observe pw-play/pw-record immediately. An unavailable device can make the
 * process exit before the test finishes waiting for its audio sample. */
export function watchAudio(child: ChildProcess) {
  let ended: Error | undefined;
  const exit = new Promise<void>((done) => {
    child.once("error", (error) => {
      ended = error;
      done();
    });
    child.once("exit", (code, signal) => {
      ended = new Error(`Audio process exited early (${code ?? signal})`);
      done();
    });
  });
  async function waitForExit() {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        exit,
        new Promise<void>((done) => {
          timer = setTimeout(done, 2000);
        }),
      ]);
      return !!ended;
    } finally {
      clearTimeout(timer);
    }
  }
  let forced = false;
  async function terminate() {
    if (ended) return;
    child.kill("SIGINT"); // pw-record flushes the WAV header on SIGINT.
    if (await waitForExit()) return;
    forced = true;
    child.kill("SIGKILL");
    if (!(await waitForExit())) throw Error("Test audio process did not exit");
  }
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= terminate());
  return {
    stop,
    async finishRecording() {
      if (ended) throw ended;
      await stop();
      if (forced) throw Error("Recorder did not finish writing the sample");
    },
  };
}
