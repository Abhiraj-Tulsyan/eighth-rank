//! Test-only help for tests that write a small shell script and then run it.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

/// Waits until a script this test has just written can be run.
///
/// Running a file just written can fail with "Text file busy" (ETXTBSY): if another
/// test thread starts a process while our write handle is open, its child inherits that
/// handle until it execs. This probes the script (with `FAKE_PROBE=1` and no arguments:
/// a script that records what it was run with must return at once on it) until the
/// exec succeeds, so the test itself never meets that race.
pub(crate) fn wait_until_runnable(program: &Path) {
    for _ in 0..200 {
        match Command::new(program).env("FAKE_PROBE", "1").status() {
            Err(e) if e.raw_os_error() == Some(26) => std::thread::sleep(Duration::from_millis(5)),
            _ => return,
        }
    }
}
