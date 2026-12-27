//! Linux settings put in place before anything else starts (they are read by
//! WebKitGTK and GStreamer when they load, and environment changes are only
//! safe while the program has a single thread).
//!
//! - With the NVIDIA driver, WebKitGTK's DMABUF renderer leaves the window
//!   blank or white (the most reported Tauri problem on Linux; WebKit bug
//!   261874). It is turned off on those machines only: elsewhere it is faster,
//!   and the Tauri docs advise against turning it off for everyone.
//! - Maia's network library starts a thread for every processor core when it
//!   loads, and keeps them. Maia uses one thread (maia.rs), so it gets one, on
//!   every system (Android: MainActivity.kt).
//! - In an AppImage, GStreamer (which plays the sounds) gets a registry of its
//!   own: the plugins sit in a folder whose path changes at every start, and
//!   sharing the system's registry made each side scan the other's plugins.
//!
//! A value the person set themselves is always kept.

use std::path::{Path, PathBuf};

/// The DMABUF renderer switch WebKitGTK reads.
pub const DMABUF_ENV: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
/// Where GStreamer keeps its plugin registry.
pub const GST_REGISTRY_ENV: &str = "GST_REGISTRY_1_0";

/// How many threads Maia's network library (rten) keeps.
pub const RTEN_THREADS_ENV: &str = "RTEN_NUM_THREADS";

/// What this machine has, as `changes` needs it.
pub struct Machine<'a> {
    /// The NVIDIA driver is loaded (/proc/driver/nvidia/version exists).
    pub nvidia: bool,
    /// Running from an AppImage (its runtime sets APPIMAGE).
    pub appimage: bool,
    /// The user's cache folder (XDG_CACHE_HOME, else ~/.cache).
    pub cache_dir: Option<PathBuf>,
    /// The environment as it is.
    pub current: &'a dyn Fn(&str) -> Option<String>,
}

/// The variables to set, and their values.
pub fn changes(machine: &Machine) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    if machine.nvidia && (machine.current)(DMABUF_ENV).is_none() {
        out.push((DMABUF_ENV, "1".to_string()));
    }
    if machine.appimage
        && (machine.current)(GST_REGISTRY_ENV).is_none()
        && let Some(cache) = &machine.cache_dir
    {
        let file = cache.join("eighth-rank").join("gstreamer-1.0-registry.bin");
        out.push((GST_REGISTRY_ENV, file.display().to_string()));
    }
    out
}

/// The user's cache folder, as the XDG rules say.
fn cache_dir() -> Option<PathBuf> {
    std::env::var_os("XDG_CACHE_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache")))
}

/// Sets them. Call first thing in `run`, while the program has one thread.
pub fn apply() {
    if std::env::var_os(RTEN_THREADS_ENV).is_none() {
        // SAFETY: as below.
        unsafe { std::env::set_var(RTEN_THREADS_ENV, "1") };
    }
    if !cfg!(target_os = "linux") {
        return;
    }
    let current = |key: &str| std::env::var(key).ok();
    let machine = Machine {
        // path-ok: Linux only (apply returns before this elsewhere)
        nvidia: Path::new("/proc/driver/nvidia/version").exists(),
        appimage: std::env::var_os("APPIMAGE").is_some(),
        cache_dir: cache_dir(),
        current: &current,
    };
    for (key, value) in changes(&machine) {
        if key == GST_REGISTRY_ENV
            && let Some(dir) = Path::new(&value).parent()
        {
            let _ = std::fs::create_dir_all(dir); // GStreamer writes the file, not its folder
        }
        // SAFETY: called at the start of `run`, before Tauri or anything
        // else has started a thread, so nothing reads the environment meanwhile.
        unsafe { std::env::set_var(key, value) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn machine<'a>(
        nvidia: bool,
        appimage: bool,
        current: &'a dyn Fn(&str) -> Option<String>,
    ) -> Machine<'a> {
        Machine {
            nvidia,
            appimage,
            // path-ok: an input; expected values are built from it with join
            cache_dir: Some(PathBuf::from("/home/learner/.cache")),
            current,
        }
    }

    const NOTHING_SET: &dyn Fn(&str) -> Option<String> = &|_| None;

    #[test]
    fn nvidia_turns_the_dmabuf_renderer_off() {
        assert_eq!(
            changes(&machine(true, false, NOTHING_SET)),
            vec![(DMABUF_ENV, "1".to_string())]
        );
    }

    #[test]
    fn other_graphics_keep_it() {
        assert_eq!(changes(&machine(false, false, NOTHING_SET)), vec![]);
    }

    #[test]
    fn an_appimage_gets_a_gstreamer_registry_of_its_own() {
        // In the cache folder, under the app's name (joined as the system joins paths).
        // path-ok: joined here exactly as the code joins it
        let file = PathBuf::from("/home/learner/.cache")
            .join("eighth-rank")
            .join("gstreamer-1.0-registry.bin");
        assert_eq!(
            changes(&machine(false, true, NOTHING_SET)),
            vec![(GST_REGISTRY_ENV, file.display().to_string())]
        );
        assert!(file.ends_with("eighth-rank/gstreamer-1.0-registry.bin"));
    }

    #[test]
    fn both_on_an_nvidia_machine_running_the_appimage() {
        let set = changes(&machine(true, true, NOTHING_SET));
        assert_eq!(
            set.iter().map(|(k, _)| *k).collect::<Vec<_>>(),
            [DMABUF_ENV, GST_REGISTRY_ENV]
        );
    }

    #[test]
    fn what_the_person_set_is_kept() {
        let mine = |key: &str| Some(format!("mine:{key}"));
        assert_eq!(changes(&machine(true, true, &mine)), vec![]);
        // Their own DMABUF choice ("0") too: only an unset variable is touched.
        let zero = |key: &str| (key == DMABUF_ENV).then(|| "0".to_string());
        assert_eq!(changes(&machine(true, false, &zero)), vec![]);
    }

    #[test]
    fn without_a_cache_folder_the_registry_is_left_alone() {
        let m = Machine {
            nvidia: false,
            appimage: true,
            cache_dir: None,
            current: NOTHING_SET,
        };
        assert_eq!(changes(&m), vec![]);
    }
}
