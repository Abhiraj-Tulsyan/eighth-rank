//! The computer the app runs on, as the engines are sized by it: how many
//! threads this app may run at once and how much memory the computer has.
//! The rules that turn these into Stockfish's `Threads` and `Hash` are in the
//! window (src/engine/resources.ts).

use serde::Serialize;

/// Which rules apply: a phone keeps some threads for the screen and the system.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Platform {
    Desktop,
    Android,
}

/// The computer's threads and memory, as the engines are sized by them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemResources {
    pub platform: Platform,
    /// Threads this app may run at once, at least 1. On Linux and Android the
    /// processors it may run on (a `taskset`, a container's CPU set or quota)
    /// rather than every processor in the computer; on Windows and macOS the
    /// computer's logical processors (on Windows those of one processor
    /// group, at most 64), even where an affinity mask or a job object lets
    /// the app use fewer.
    pub threads: u32,
    /// The computer's memory in bytes as the system reports it (a little less
    /// than the size it was sold with); 0 when it could not be read.
    pub memory_bytes: u64,
}

impl SystemResources {
    /// This computer, now.
    pub fn here() -> SystemResources {
        SystemResources {
            platform: if cfg!(target_os = "android") {
                Platform::Android
            } else {
                Platform::Desktop
            },
            threads: usable_threads(),
            memory_bytes: total_memory().unwrap_or(0),
        }
    }
}

/// This computer's threads and memory, which the engines are sized by.
#[tauri::command]
pub async fn system_resources() -> SystemResources {
    SystemResources::here()
}

/// Rust's `available_parallelism`, 1 when the system does not say. On Linux
/// and Android: the processors in this thread's affinity mask
/// (sched_getaffinity), at most its cgroup's CPU quota. On Windows:
/// GetSystemInfo's dwNumberOfProcessors, the logical processors of the
/// process's group, whatever its affinity mask or job object allows (Rust's
/// documentation: "may overcount"). On macOS: the processors online (sysconf
/// _SC_NPROCESSORS_ONLN); macOS has no affinity masks.
fn usable_threads() -> u32 {
    std::thread::available_parallelism().map_or(1, |n| u32::try_from(n.get()).unwrap_or(u32::MAX))
}

/// The first `MemTotal` of /proc/meminfo, in bytes. The kernel writes it in
/// KiB with the unit "kB" (proc(5)): physical memory less what firmware and
/// the kernel itself keep, which is why a "4 GB" laptop shows about 3.7 GiB.
#[cfg(any(target_os = "linux", target_os = "android", test))]
fn mem_total(meminfo: &str) -> Option<u64> {
    let line = meminfo.lines().find(|l| l.starts_with("MemTotal:"))?;
    match line["MemTotal:".len()..]
        .split_whitespace()
        .collect::<Vec<_>>()[..]
    {
        [kib, "kB"] => kib.parse::<u64>().ok()?.checked_mul(1024),
        _ => None,
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn total_memory() -> Option<u64> {
    // path-ok: a file of Linux and Android only
    mem_total(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

#[cfg(target_os = "macos")]
fn total_memory() -> Option<u64> {
    use std::ffi::{c_char, c_int, c_void};
    unsafe extern "C" {
        // libSystem, which every macOS program links.
        fn sysctlbyname(
            name: *const c_char,
            oldp: *mut c_void,
            oldlenp: *mut usize,
            newp: *mut c_void,
            newlen: usize,
        ) -> c_int;
    }
    let mut bytes: u64 = 0;
    let mut len = size_of::<u64>();
    // SAFETY: the name ends with NUL; `bytes` has room for `len` bytes, the
    // 64-bit number hw.memsize is; nothing is written back (newp is null).
    let status = unsafe {
        sysctlbyname(
            c"hw.memsize".as_ptr(),
            (&raw mut bytes).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    (status == 0 && len == size_of::<u64>()).then_some(bytes)
}

#[cfg(windows)]
fn total_memory() -> Option<u64> {
    /// MEMORYSTATUSEX (sysinfoapi.h).
    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut status = MemoryStatusEx {
        length: size_of::<MemoryStatusEx>() as u32,
        ..Default::default()
    };
    // SAFETY: `status` is a MEMORYSTATUSEX whose dwLength says its size, as
    // the function requires; it only writes into it.
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) } != 0;
    ok.then_some(status.total_phys)
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    windows
)))]
fn total_memory() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;

    /// /proc/meminfo's first lines as real computers print them.
    fn meminfo(total_kib: &str) -> String {
        format!(
            "MemTotal:       {total_kib} kB\nMemFree:          512000 kB\nMemAvailable:    1024000 kB\nBuffers:           81234 kB\n"
        )
    }

    #[test]
    fn reads_the_total_from_proc_meminfo_in_bytes() {
        // A laptop sold with 4 GB, a phone with 6 GB, a phone with 2 GB and a
        // desktop with 16 GB: each reports less than it was sold with.
        for (kib, bytes) in [
            ("3884476", 3_884_476 * 1024),   // 3.70 GiB
            ("5605152", 5_605_152 * 1024),   // 5.35 GiB
            ("1857420", 1_857_420 * 1024),   // 1.77 GiB
            ("16304184", 16_304_184 * 1024), // 15.5 GiB
        ] {
            assert_eq!(mem_total(&meminfo(kib)), Some(bytes), "{kib} kB");
        }
        // This computer's 128 GiB (131252836 kB) is past 32 bits.
        assert_eq!(mem_total(&meminfo("131252836")), Some(134_402_904_064));
    }

    #[test]
    fn a_meminfo_it_cannot_read_gives_no_total() {
        for text in [
            "",
            "MemFree:          512000 kB\n",           // no MemTotal
            "MemTotal:\n",                             // no number
            "MemTotal:       lots kB\n",               // not a number
            "MemTotal:       -4 kB\n",                 // negative
            "MemTotal:       3884476 MB\n",            // another unit
            "MemTotal:       3884476\n",               // no unit
            "MemTotal:       3884476 kB extra\n",      // something after it
            "MemTotal:       18446744073709551615 kB", // overflows in bytes
            "SwapMemTotal:   3884476 kB\n",            // another line's name
        ] {
            assert_eq!(mem_total(text), None, "{text:?}");
        }
    }

    #[test]
    fn says_which_rules_apply() {
        assert_eq!(
            SystemResources::here().platform,
            if cfg!(target_os = "android") {
                Platform::Android
            } else {
                Platform::Desktop
            }
        );
    }

    #[test]
    fn threads_are_the_ones_this_process_may_use() {
        let here = SystemResources::here();
        assert!(here.threads >= 1);
        assert_eq!(
            here.threads as usize,
            std::thread::available_parallelism().unwrap().get()
        );
    }

    #[test]
    fn memory_is_plausible() {
        // Every computer the app runs on has more than 512 MiB and less than
        // 64 TiB; 0 would mean it was not read.
        let bytes = SystemResources::here().memory_bytes;
        assert!(bytes > GIB / 2 && bytes < 64 * 1024 * GIB, "{bytes}");
    }

    /// The same number through another way of asking the kernel: glibc's
    /// `_PHYS_PAGES` comes from sysinfo(2), not from /proc/meminfo.
    #[cfg(target_os = "linux")]
    #[test]
    fn memory_matches_the_kernels_count_of_pages() {
        let getconf = |name: &str| -> u64 {
            let out = std::process::Command::new("getconf")
                .arg(name)
                .output()
                .expect("getconf runs");
            assert!(out.status.success(), "getconf {name}");
            String::from_utf8(out.stdout)
                .unwrap()
                .trim()
                .parse()
                .unwrap()
        };
        assert_eq!(
            SystemResources::here().memory_bytes,
            getconf("_PHYS_PAGES") * getconf("PAGESIZE")
        );
    }

    /// The same number as the sysctl tool prints.
    #[cfg(target_os = "macos")]
    #[test]
    fn memory_matches_sysctl() {
        let out = std::process::Command::new("sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .expect("sysctl runs");
        assert!(out.status.success());
        let expected: u64 = String::from_utf8(out.stdout)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_eq!(SystemResources::here().memory_bytes, expected);
    }

    /// The same number as Windows' inventory (WMI) gives, read by another
    /// program. Win32_ComputerSystem's TotalPhysicalMemory is the same count:
    /// its documented source is MEMORYSTATUS's dwTotalPhys, what
    /// GlobalMemoryStatus answers (Microsoft's Win32_ComputerSystem page,
    /// MappingStrings), and Wine's copy of the class reads it from
    /// GlobalMemoryStatusEx. It changes only where memory is added to a
    /// running computer (a virtual machine's hot-added memory), so the app
    /// reads its own before and after.
    #[cfg(windows)]
    #[test]
    fn memory_matches_windows_inventory() {
        let before = SystemResources::here().memory_bytes;
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg("(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory")
            .output()
            .expect("powershell runs");
        let after = SystemResources::here().memory_bytes;
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success(),
            "{text}{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let wmi: u64 = text
            .trim()
            .parse()
            .unwrap_or_else(|_| panic!("PowerShell said {text:?}"));
        assert!(
            (before.min(after)..=before.max(after)).contains(&wmi),
            "WMI {wmi} bytes, the app {before} then {after}"
        );
    }

    #[cfg(target_os = "linux")]
    mod affinity {
        //! glibc's calls for a thread's CPU set (cpu_set_t: 1024 bits).
        unsafe extern "C" {
            fn sched_getaffinity(pid: i32, size: usize, mask: *mut u8) -> i32;
            fn sched_setaffinity(pid: i32, size: usize, mask: *const u8) -> i32;
        }
        pub const SET_BYTES: usize = 128;

        /// The CPUs the calling thread may run on.
        pub fn get() -> Vec<usize> {
            let mut mask = [0u8; SET_BYTES];
            // SAFETY: pid 0 is the calling thread; `mask` has SET_BYTES bytes.
            let status = unsafe { sched_getaffinity(0, SET_BYTES, mask.as_mut_ptr()) };
            assert_eq!(status, 0, "sched_getaffinity");
            (0..SET_BYTES * 8)
                .filter(|cpu| mask[cpu / 8] & (1 << (cpu % 8)) != 0)
                .collect()
        }

        /// Lets the calling thread run on `cpus` only.
        pub fn set(cpus: &[usize]) {
            let mut mask = [0u8; SET_BYTES];
            for cpu in cpus {
                mask[cpu / 8] |= 1 << (cpu % 8);
            }
            // SAFETY: pid 0 is the calling thread; `mask` has SET_BYTES bytes.
            let status = unsafe { sched_setaffinity(0, SET_BYTES, mask.as_ptr()) };
            assert_eq!(status, 0, "sched_setaffinity {cpus:?}");
        }
    }

    /// A program started with `taskset -c 0`, or in a container given one or
    /// two CPUs, counts those, not the computer's: 8th Rank must not start 16
    /// engine threads on a computer that lets it use 1. (Linux reads a
    /// thread's own CPU set, so this thread's limit touches no other test.)
    #[cfg(target_os = "linux")]
    #[test]
    fn threads_follow_the_cpus_the_app_may_run_on() {
        std::thread::spawn(|| {
            let allowed = affinity::get();
            let unlimited = SystemResources::here().threads;
            affinity::set(&allowed[..1]);
            assert_eq!(SystemResources::here().threads, 1);
            if unlimited >= 2 && allowed.len() >= 2 {
                affinity::set(&allowed[..2]);
                assert_eq!(SystemResources::here().threads, 2);
            }
            affinity::set(&allowed);
            assert_eq!(SystemResources::here().threads, unlimited);
        })
        .join()
        .unwrap();
    }

    /// Through the app's real command list, as the window calls it.
    #[cfg(not(target_os = "android"))]
    #[test]
    fn the_window_gets_them_by_ipc() {
        use serde_json::Value;
        use tauri::ipc::{CallbackFn, InvokeBody};
        use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
        use tauri::webview::InvokeRequest;

        let app = mock_builder()
            .invoke_handler(crate::specta_builder::<tauri::test::MockRuntime>().invoke_handler())
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let url = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        let answer = get_ipc_response(
            &window,
            InvokeRequest {
                cmd: "system_resources".into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: url.parse().unwrap(),
                body: InvokeBody::Json(serde_json::json!({})),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap())
        .unwrap();
        let here = SystemResources::here();
        assert_eq!(
            answer,
            serde_json::json!({
                "platform": "desktop",
                "threads": here.threads,
                "memoryBytes": here.memory_bytes,
            })
        );
    }
}
