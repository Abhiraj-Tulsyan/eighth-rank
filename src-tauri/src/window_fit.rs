//! Opens the main window wholly on the screen it opens on.
//!
//! The window asks for 1280×820 (tauri.conf.json), centred. On a smaller
//! screen that hung it off the edges: on a Mac 1024 points wide it opened 128
//! points off the left edge with the sidebar cut off, and on a 1366×768 laptop
//! its bottom went below the taskbar. So the window starts hidden
//! (`"visible": false`), and `show_main` fits it to the work area of its
//! monitor (the screen without the menu bar, Dock or taskbar), centres it
//! there and only then shows it, so it never jumps.
//!
//! The rule (`place`), for the width and the height each on its own:
//! - the preferred size, if it fits with `MARGIN` to spare on both sides;
//! - otherwise what is left inside that margin, but never less than the
//!   minimum (then the margin shrinks instead);
//! - if not even the minimum fits, the window fills the work area and its
//!   minimum gives way to that size. A window bigger than the screen cannot
//!   be reached by its title bar or its far edges, while a smaller one can
//!   still be used, moved and resized. Maximising was the other choice: it
//!   covers the same area, but each system does it its own way (macOS
//!   zooms), the minimum would still have to give way, and un-maximising
//!   would bring back a window too big for the screen.
//! - centred in the work area.
//!
//! The frame (title bar and borders) counts where the system knows it before
//! the window is shown: Windows and macOS. On Linux the window manager adds
//! its frame when the window is first shown, so it counts as nothing there:
//! the margin leaves some room for it, and no window manager (as in the
//! real-app tests) means no frame.

use std::fmt;

use tauri::{
    LogicalSize, Manager, PhysicalPosition, PhysicalRect, PhysicalSize, Runtime, WebviewWindow,
    utils::config::WindowConfig,
};

/// The window that `show_main` fits and shows (tauri.conf.json).
pub const MAIN: &str = "main";

/// What a window made smaller keeps free on each side, in logical pixels.
pub const MARGIN: f64 = 16.0;

/// Where the window opens and how big, in the monitor's physical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placement {
    /// The top-left corner of the whole window, frame included.
    pub position: PhysicalPosition<i32>,
    /// The window's content, without the frame (what `set_size` takes).
    pub size: PhysicalSize<u32>,
    /// The minimum size, lowered to `size` where the configured one does not
    /// fit the work area; `None` when it fits.
    pub min_size: Option<PhysicalSize<u32>>,
}

impl fmt::Display for Placement {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}×{} at ({}, {})",
            self.size.width, self.size.height, self.position.x, self.position.y
        )?;
        if let Some(min) = self.min_size {
            write!(f, ", minimum now {}×{}", min.width, min.height)?;
        }
        Ok(())
    }
}

/// One direction of the rule: the content's length, its minimum and the gap
/// before the window. `None` when the frame alone fills what is available.
fn axis(
    available: u32,
    frame: u32,
    preferred: u32,
    minimum: u32,
    margin: u32,
) -> Option<(u32, u32, u32)> {
    let room = available.checked_sub(frame).filter(|&room| room > 0)?;
    let (size, min) = if minimum > room {
        (room, room)
    } else {
        (
            preferred
                .min(room.saturating_sub(margin.saturating_mul(2)))
                .max(minimum),
            minimum,
        )
    };
    Some((size, min, (room - size) / 2))
}

/// Where the window goes and how big it is, on a monitor whose work area is
/// `work_area` (physical pixels, as Tauri reports it) at `scale` physical
/// pixels per logical one. `frame` is what the title bar and borders add to
/// the content (physical). `preferred` and `minimum` are the content sizes
/// from the configuration (logical). `None` when there is nothing to fit to
/// (an empty work area, or a scale that is not a positive number).
pub fn place(
    work_area: PhysicalRect<i32, u32>,
    scale: f64,
    frame: PhysicalSize<u32>,
    preferred: LogicalSize<f64>,
    minimum: LogicalSize<f64>,
) -> Option<Placement> {
    if !(scale.is_finite() && scale > 0.0) {
        return None;
    }
    let preferred: PhysicalSize<u32> = preferred.to_physical(scale);
    let minimum: PhysicalSize<u32> = minimum.to_physical(scale);
    let margin: PhysicalSize<u32> = LogicalSize::new(MARGIN, MARGIN).to_physical(scale);
    let area = work_area.size;
    let (width, min_width, left) = axis(
        area.width,
        frame.width,
        preferred.width,
        minimum.width,
        margin.width,
    )?;
    let (height, min_height, top) = axis(
        area.height,
        frame.height,
        preferred.height,
        minimum.height,
        margin.height,
    )?;
    // A gap is at most half a u32, so it fits an i32.
    let offset =
        |start: i32, gap: u32| start.saturating_add(i32::try_from(gap).unwrap_or(i32::MAX));
    Some(Placement {
        position: PhysicalPosition::new(
            offset(work_area.position.x, left),
            offset(work_area.position.y, top),
        ),
        size: PhysicalSize::new(width, height),
        min_size: (min_width < minimum.width || min_height < minimum.height)
            .then(|| PhysicalSize::new(min_width, min_height)),
    })
}

/// What fitting needs from the window. `WebviewWindow` is the real one; the
/// tests use a stand-in that records what was asked of it.
trait Window {
    /// The work area and scale of the monitor the window is on, or of the
    /// main monitor while that is not known.
    fn monitor(&self) -> tauri::Result<Option<(PhysicalRect<i32, u32>, f64)>>;
    /// What the frame adds to the content, where it is known before the
    /// window is first shown.
    fn frame(&self) -> tauri::Result<PhysicalSize<u32>>;
    fn lower_minimum(&self, size: PhysicalSize<u32>) -> tauri::Result<()>;
    fn resize(&self, size: PhysicalSize<u32>) -> tauri::Result<()>;
    fn move_to(&self, position: PhysicalPosition<i32>) -> tauri::Result<()>;
    fn reveal(&self) -> tauri::Result<()>;
}

impl<R: Runtime> Window for WebviewWindow<R> {
    fn monitor(&self) -> tauri::Result<Option<(PhysicalRect<i32, u32>, f64)>> {
        let monitor = match self.current_monitor()? {
            Some(monitor) => Some(monitor),
            None => self.primary_monitor()?,
        };
        Ok(monitor.map(|m| (*m.work_area(), m.scale_factor())))
    }

    /// On Linux the frame is not known: the window manager adds it when the
    /// window is first shown, and until then tao (0.38) reports the window's
    /// position as its outer size.
    fn frame(&self) -> tauri::Result<PhysicalSize<u32>> {
        if cfg!(target_os = "linux") {
            return Ok(PhysicalSize::new(0, 0));
        }
        let (outer, inner) = (self.outer_size()?, self.inner_size()?);
        Ok(PhysicalSize::new(
            outer.width.saturating_sub(inner.width),
            outer.height.saturating_sub(inner.height),
        ))
    }

    fn lower_minimum(&self, size: PhysicalSize<u32>) -> tauri::Result<()> {
        self.set_min_size(Some(size))
    }

    fn resize(&self, size: PhysicalSize<u32>) -> tauri::Result<()> {
        self.set_size(size)
    }

    fn move_to(&self, position: PhysicalPosition<i32>) -> tauri::Result<()> {
        self.set_position(position)
    }

    fn reveal(&self) -> tauri::Result<()> {
        self.show()
    }
}

/// The preferred and minimum content sizes a window configuration asks for.
fn sizes(config: &WindowConfig) -> (LogicalSize<f64>, LogicalSize<f64>) {
    (
        LogicalSize::new(config.width, config.height),
        LogicalSize::new(
            config.min_width.unwrap_or(config.width),
            config.min_height.unwrap_or(config.height),
        ),
    )
}

/// Sizes and moves the hidden window by `place`. Says what it did, or `None`
/// when there was nothing to fit to.
fn fit(
    window: &impl Window,
    preferred: LogicalSize<f64>,
    minimum: LogicalSize<f64>,
) -> tauri::Result<Option<String>> {
    let Some((area, scale)) = window.monitor()? else {
        return Ok(None);
    };
    let Some(placement) = place(area, scale, window.frame()?, preferred, minimum) else {
        return Ok(None);
    };
    // The minimum first: a size below the old minimum would be refused.
    if let Some(min) = placement.min_size {
        window.lower_minimum(min)?;
    }
    window.resize(placement.size)?;
    window.move_to(placement.position)?;
    Ok(Some(format!(
        "{placement} on a work area of {}×{} at ({}, {}), scale {scale}",
        area.size.width, area.size.height, area.position.x, area.position.y
    )))
}

/// Fits the window (when its sizes are known) and shows it. It is shown even
/// when it cannot be fitted: a window too big is better than none.
fn fit_and_show(window: &impl Window, sizes: Option<(LogicalSize<f64>, LogicalSize<f64>)>) {
    match sizes.map(|(preferred, minimum)| fit(window, preferred, minimum)) {
        Some(Ok(Some(fitted))) => log::info!("window: {fitted}"),
        Some(Ok(None)) => log::warn!("window: no screen size to fit it to; opened as configured"),
        Some(Err(err)) => log::warn!("window: could not fit it to the screen: {err}"),
        None => log::warn!("window: no configuration for {MAIN:?}; opened as it is"),
    }
    if let Err(err) = window.reveal() {
        log::error!("window: could not show it: {err}");
    }
}

/// Fits the main window to its screen and shows it. Call first in `setup`:
/// the window is made hidden (tauri.conf.json).
pub fn show_main<R: Runtime, M: Manager<R>>(app: &M) {
    let Some(window) = app.get_webview_window(MAIN) else {
        log::error!("window: there is no window labelled {MAIN:?}");
        return;
    };
    let config = app.config().app.windows.iter().find(|w| w.label == MAIN);
    fit_and_show(&window, config.map(sizes));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The sizes tauri.conf.json asks for (`the_shipped_window_starts_hidden_at_these_sizes`).
    const PREFERRED: LogicalSize<f64> = LogicalSize::new(1280.0, 820.0);
    const MINIMUM: LogicalSize<f64> = LogicalSize::new(900.0, 600.0);

    fn area(x: i32, y: i32, width: u32, height: u32) -> PhysicalRect<i32, u32> {
        PhysicalRect {
            position: PhysicalPosition::new(x, y),
            size: PhysicalSize::new(width, height),
        }
    }

    fn frame(width: u32, height: u32) -> PhysicalSize<u32> {
        PhysicalSize::new(width, height)
    }

    /// Placement with the shipped sizes.
    fn shipped(
        work_area: PhysicalRect<i32, u32>,
        scale: f64,
        frame: PhysicalSize<u32>,
    ) -> Placement {
        place(work_area, scale, frame, PREFERRED, MINIMUM).expect("a placement")
    }

    fn placed(x: i32, y: i32, width: u32, height: u32) -> Placement {
        Placement {
            position: PhysicalPosition::new(x, y),
            size: PhysicalSize::new(width, height),
            min_size: None,
        }
    }

    /// The whole window, frame included, lies inside the work area.
    fn inside(p: Placement, work_area: PhysicalRect<i32, u32>, frame: PhysicalSize<u32>) -> bool {
        let (ax, ay) = (
            i64::from(work_area.position.x),
            i64::from(work_area.position.y),
        );
        let (x, y) = (i64::from(p.position.x), i64::from(p.position.y));
        x >= ax
            && y >= ay
            && x + i64::from(p.size.width) + i64::from(frame.width)
                <= ax + i64::from(work_area.size.width)
            && y + i64::from(p.size.height) + i64::from(frame.height)
                <= ay + i64::from(work_area.size.height)
    }

    // Each expected value below is worked out from the rule in the module
    // notes: preferred 1280×820 kept if it fits with 16 px spare on each side,
    // else the room inside the margin, never below 900×600 unless even that
    // does not fit; centred, with any odd pixel left after the window.

    #[test]
    fn a_1024x768_screen_with_no_panels_gets_the_room_inside_the_margin() {
        // Linux under Xvfb, as in the real-app test: no window manager, no frame.
        // 1024 − 2×16 = 992 wide, 768 − 2×16 = 736 tall, 16 from each edge.
        let screen = area(0, 0, 1024, 768);
        let p = shipped(screen, 1.0, frame(0, 0));
        assert_eq!(p, placed(16, 16, 992, 736));
        assert!(inside(p, screen, frame(0, 0)));
    }

    #[test]
    fn a_1024x768_mac_fits_below_the_menu_bar_and_above_the_dock() {
        // GitHub's macOS runners: a 25-point menu bar, a 70-point Dock, a
        // 28-point title bar. Work area 1024×673 at (0, 25).
        // Width: 1024 − 32 = 992 (the window used to open at x = −128).
        // Height: 673 − 28 = 645 for content and margins; 645 − 32 = 613.
        // Top: (673 − 28 − 613) / 2 = 16 below the menu bar: y = 41.
        let work = area(0, 25, 1024, 673);
        let p = shipped(work, 1.0, frame(0, 28));
        assert_eq!(p, placed(16, 41, 992, 613));
        assert!(inside(p, work, frame(0, 28)));
    }

    #[test]
    fn a_1280x800_retina_mac_at_scale_2_counts_in_physical_pixels() {
        // 1280×800 points at scale 2: a menu bar of 25 points and a Dock of 70
        // leave a work area of 1280×705 points, 2560×1410 physical at (0, 50).
        // Preferred 2560×1640, minimum 1800×1200, margin 32, title bar 56.
        // Width: 2560 − 64 = 2496 (1248 points), left (2560 − 2496) / 2 = 32.
        // Height: 1410 − 56 − 64 = 1290 (645 points), top 50 + 32 = 82.
        let work = area(0, 50, 2560, 1410);
        let p = shipped(work, 2.0, frame(0, 56));
        assert_eq!(p, placed(32, 82, 2496, 1290));
        assert!(inside(p, work, frame(0, 56)));
    }

    #[test]
    fn a_1366x768_laptop_with_a_40_px_taskbar_keeps_the_width_and_shrinks_the_height() {
        // Windows at 100%: work area 1366×728; the frame adds 8 px of border
        // on each side and below and a 31-px title bar: 16×39.
        // Width: 1280 + 16 + 32 = 1328 ≤ 1366: kept; left (1366 − 1296) / 2 = 35.
        // Height: 820 + 39 + 32 = 891 > 728: 728 − 39 − 32 = 657; top 16.
        let work = area(0, 0, 1366, 728);
        let p = shipped(work, 1.0, frame(16, 39));
        assert_eq!(p, placed(35, 16, 1280, 657));
        assert!(inside(p, work, frame(16, 39)));
    }

    #[test]
    fn a_1440x900_screen_with_a_48_px_taskbar_keeps_the_width_and_shrinks_the_height() {
        // Windows 11 at 100%: work area 1440×852, frame 16×39.
        // Width kept; left (1440 − 1296) / 2 = 72.
        // Height: 852 − 39 − 32 = 781 < 820; top (852 − 39 − 781) / 2 = 16.
        let work = area(0, 0, 1440, 852);
        let p = shipped(work, 1.0, frame(16, 39));
        assert_eq!(p, placed(72, 16, 1280, 781));
        assert!(inside(p, work, frame(16, 39)));
    }

    #[test]
    fn a_1920x1080_screen_keeps_the_preferred_size_centred() {
        // Windows at 100%, 48-px taskbar: work area 1920×1032, frame 16×39.
        // 1280×820 fits; left (1920 − 1296) / 2 = 312, top (1032 − 859) / 2 = 86
        // (86.5: the odd pixel goes below the window).
        let work = area(0, 0, 1920, 1032);
        let p = shipped(work, 1.0, frame(16, 39));
        assert_eq!(p, placed(312, 86, 1280, 820));
    }

    #[test]
    fn a_1920x1080_laptop_at_150_percent_shrinks_both_ways() {
        // Windows at 150%: 1920×1008 physical work area (a 48-point taskbar is
        // 72 px), frame 24×58. Preferred 1920×1230, minimum 1350×900, margin 24.
        // Width: 1920 − 24 − 48 = 1848; left (1920 − 24 − 1848) / 2 = 24.
        // Height: 1008 − 58 − 48 = 902 (just above the minimum 900); top 24.
        let work = area(0, 0, 1920, 1008);
        let p = shipped(work, 1.5, frame(24, 58));
        assert_eq!(p, placed(24, 24, 1848, 902));
        assert!(inside(p, work, frame(24, 58)));
    }

    #[test]
    fn a_2560x1440_screen_keeps_the_preferred_size_centred_below_the_top_bar() {
        // GNOME's 32-px top bar: work area 2560×1408 at (0, 32), no frame known.
        // Left (2560 − 1280) / 2 = 640; top 32 + (1408 − 820) / 2 = 326.
        let p = shipped(area(0, 32, 2560, 1408), 1.0, frame(0, 0));
        assert_eq!(p, placed(640, 326, 1280, 820));
    }

    #[test]
    fn a_2560x1440_screen_at_scale_2_is_1280x720_and_shrinks_the_height() {
        // Scale 2: 1280×720 logical. Preferred 2560×1640 physical, margin 32.
        // Width: 2560 − 64 = 2496; left 32. Height: 1440 − 64 = 1376; top 32.
        let p = shipped(area(0, 0, 2560, 1440), 2.0, frame(0, 0));
        assert_eq!(p, placed(32, 32, 2496, 1376));
    }

    #[test]
    fn a_second_monitor_places_the_window_on_that_monitor() {
        // To the right of a 1920-px main screen: work area 2560×1400 at (1920, 0).
        // Left 1920 + (2560 − 1280) / 2 = 2560; top (1400 − 820) / 2 = 290.
        assert_eq!(
            shipped(area(1920, 0, 2560, 1400), 1.0, frame(0, 0)),
            placed(2560, 290, 1280, 820)
        );
        // To the left of it (negative coordinates): 1366×728 at (−1366, 0).
        // Width kept: left −1366 + (1366 − 1280) / 2 = −1323. Height 728 − 32 = 696.
        let work = area(-1366, 0, 1366, 728);
        let p = shipped(work, 1.0, frame(0, 0));
        assert_eq!(p, placed(-1323, 16, 1280, 696));
        assert!(inside(p, work, frame(0, 0)));
    }

    #[test]
    fn the_preferred_size_is_kept_exactly_when_it_fits_with_the_margin() {
        // 1280 + 32 = 1312 and 820 + 32 = 852: kept, 16 from each edge.
        assert_eq!(
            shipped(area(0, 0, 1312, 852), 1.0, frame(0, 0)),
            placed(16, 16, 1280, 820)
        );
        // One pixel less each way: one pixel smaller, the margin kept.
        assert_eq!(
            shipped(area(0, 0, 1311, 851), 1.0, frame(0, 0)),
            placed(16, 16, 1279, 819)
        );
    }

    #[test]
    fn the_margin_shrinks_before_the_minimum_does() {
        // 920×620: 920 − 32 = 888 < 900, so 900 wide with (920 − 900) / 2 = 10
        // either side; 620 − 32 = 588 < 600, so 600 tall, 10 above and below.
        assert_eq!(
            shipped(area(0, 0, 920, 620), 1.0, frame(0, 0)),
            placed(10, 10, 900, 600)
        );
        // A 1024×600 netbook: the width keeps its margin, the height is the
        // minimum, flush with the top and bottom.
        assert_eq!(
            shipped(area(0, 0, 1024, 600), 1.0, frame(0, 0)),
            placed(16, 0, 992, 600)
        );
        // Exactly the minimum, frame included: it fills the work area.
        assert_eq!(
            shipped(area(0, 0, 916, 639), 1.0, frame(16, 39)),
            placed(0, 0, 900, 600)
        );
    }

    #[test]
    fn where_not_even_the_minimum_fits_the_window_fills_the_work_area_and_the_minimum_gives_way() {
        // An 800×600 screen with a 40-px taskbar on Windows: work area 800×560,
        // frame 16×39. Content 784×521 (800 − 16, 560 − 39), at the corner.
        let work = area(0, 0, 800, 560);
        let p = shipped(work, 1.0, frame(16, 39));
        assert_eq!(
            p,
            Placement {
                position: PhysicalPosition::new(0, 0),
                size: PhysicalSize::new(784, 521),
                min_size: Some(PhysicalSize::new(784, 521)),
            }
        );
        assert!(inside(p, work, frame(16, 39)));
        assert_eq!(p.to_string(), "784×521 at (0, 0), minimum now 784×521");
    }

    #[test]
    fn a_small_mac_on_larger_text_lowers_only_the_minimum_height() {
        // A 13-inch MacBook Air on "Larger Text": 1024×665 points at scale 2.
        // A 37-point menu bar (the notch) and a 70-point Dock leave 1024×558
        // points: 2048×1116 physical at (0, 74); title bar 56 physical.
        // Width: 2048 − 64 = 1984 (≥ 1800); left 32.
        // Height: 1116 − 56 = 1060 < 1200: content 1060 (530 points), top 74,
        // and the minimum height goes down to 1060; the minimum width stays.
        let work = area(0, 74, 2048, 1116);
        let p = shipped(work, 2.0, frame(0, 56));
        assert_eq!(
            p,
            Placement {
                position: PhysicalPosition::new(32, 74),
                size: PhysicalSize::new(1984, 1060),
                min_size: Some(PhysicalSize::new(1800, 1060)),
            }
        );
        assert!(inside(p, work, frame(0, 56)));
    }

    #[test]
    fn nothing_to_fit_to_gives_no_placement() {
        let screen = area(0, 0, 1024, 768);
        assert_eq!(
            place(area(0, 0, 0, 0), 1.0, frame(0, 0), PREFERRED, MINIMUM),
            None
        );
        assert_eq!(
            place(area(0, 0, 1024, 0), 1.0, frame(0, 0), PREFERRED, MINIMUM),
            None
        );
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(
                place(screen, scale, frame(0, 0), PREFERRED, MINIMUM),
                None,
                "scale {scale}"
            );
        }
        // A frame as big as the screen leaves no room for content.
        assert_eq!(place(screen, 1.0, frame(1024, 0), PREFERRED, MINIMUM), None);
        assert_eq!(place(screen, 1.0, frame(0, 800), PREFERRED, MINIMUM), None);
    }

    #[test]
    fn any_work_area_holds_the_whole_window_within_the_preferred_and_minimum_sizes() {
        // Every combination of these: the window is wholly inside, never larger
        // than preferred, never smaller than the minimum unless that is what
        // was lowered (and then exactly the room there is).
        for scale in [1.0, 1.25, 1.5, 1.75, 2.0, 3.0] {
            let preferred: PhysicalSize<u32> = PREFERRED.to_physical(scale);
            let minimum: PhysicalSize<u32> = MINIMUM.to_physical(scale);
            for (fw, fh) in [(0, 0), (0, 28), (16, 39), (24, 58)] {
                for width in (400..=4000).step_by(37) {
                    for height in (300..=2400).step_by(29) {
                        for (x, y) in [(0, 0), (0, 25), (-1920, 0), (2560, -300)] {
                            let work = area(x, y, width, height);
                            let p = shipped(work, scale, frame(fw, fh));
                            assert!(inside(p, work, frame(fw, fh)), "{p:?} outside {work:?}");
                            assert!(
                                p.size.width <= preferred.width
                                    && p.size.height <= preferred.height
                            );
                            let min = p.min_size.unwrap_or(minimum);
                            assert!(
                                p.size.width >= min.width && p.size.height >= min.height,
                                "{p:?}"
                            );
                            if let Some(lowered) = p.min_size {
                                assert!(
                                    lowered.width < minimum.width
                                        || lowered.height < minimum.height
                                );
                                assert!(
                                    lowered.width == minimum.width || lowered.width == width - fw
                                );
                                assert!(
                                    lowered.height == minimum.height
                                        || lowered.height == height - fh
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    /// A window that records what is asked of it, on a monitor of our choice.
    struct Fake {
        monitor: Option<(PhysicalRect<i32, u32>, f64)>,
        frame: PhysicalSize<u32>,
        /// The step that fails, if one does.
        fails: Option<&'static str>,
        calls: std::cell::RefCell<Vec<String>>,
    }

    impl Fake {
        fn on(monitor: Option<(PhysicalRect<i32, u32>, f64)>) -> Self {
            Fake {
                monitor,
                frame: PhysicalSize::new(0, 0),
                fails: None,
                calls: Default::default(),
            }
        }

        fn step(&self, name: &'static str, detail: String) -> tauri::Result<()> {
            self.calls.borrow_mut().push(format!("{name}{detail}"));
            match self.fails {
                Some(failing) if failing == name => Err(tauri::Error::WindowNotFound),
                _ => Ok(()),
            }
        }

        fn calls(&self) -> Vec<String> {
            self.calls.borrow().clone()
        }
    }

    impl Window for Fake {
        fn monitor(&self) -> tauri::Result<Option<(PhysicalRect<i32, u32>, f64)>> {
            self.step("monitor", String::new()).map(|()| self.monitor)
        }
        fn frame(&self) -> tauri::Result<PhysicalSize<u32>> {
            self.step("frame", String::new()).map(|()| self.frame)
        }
        fn lower_minimum(&self, s: PhysicalSize<u32>) -> tauri::Result<()> {
            self.step("minimum", format!(" {}×{}", s.width, s.height))
        }
        fn resize(&self, s: PhysicalSize<u32>) -> tauri::Result<()> {
            self.step("size", format!(" {}×{}", s.width, s.height))
        }
        fn move_to(&self, p: PhysicalPosition<i32>) -> tauri::Result<()> {
            self.step("position", format!(" {},{}", p.x, p.y))
        }
        fn reveal(&self) -> tauri::Result<()> {
            self.step("show", String::new())
        }
    }

    const SHIPPED: Option<(LogicalSize<f64>, LogicalSize<f64>)> = Some((PREFERRED, MINIMUM));

    #[test]
    fn the_window_is_sized_and_placed_before_it_is_shown() {
        let window = Fake::on(Some((area(0, 0, 1024, 768), 1.0)));
        fit_and_show(&window, SHIPPED);
        assert_eq!(
            window.calls(),
            ["monitor", "frame", "size 992×736", "position 16,16", "show"]
        );
    }

    #[test]
    fn the_frame_counts_and_the_minimum_is_lowered_before_the_size() {
        // The 800×560 work area with a 16×39 frame (see the placement test).
        let mut window = Fake::on(Some((area(0, 0, 800, 560), 1.0)));
        window.frame = PhysicalSize::new(16, 39);
        fit_and_show(&window, SHIPPED);
        assert_eq!(
            window.calls(),
            [
                "monitor",
                "frame",
                "minimum 784×521",
                "size 784×521",
                "position 0,0",
                "show"
            ]
        );
    }

    #[test]
    fn the_window_is_shown_even_when_it_cannot_be_fitted() {
        // No monitor known.
        let window = Fake::on(None);
        fit_and_show(&window, SHIPPED);
        assert_eq!(window.calls(), ["monitor", "show"]);
        // A monitor with nothing to fit to.
        let window = Fake::on(Some((area(0, 0, 0, 0), 1.0)));
        fit_and_show(&window, SHIPPED);
        assert_eq!(window.calls(), ["monitor", "frame", "show"]);
        // No configuration to take the sizes from.
        let window = Fake::on(Some((area(0, 0, 1024, 768), 1.0)));
        fit_and_show(&window, None);
        assert_eq!(window.calls(), ["show"]);
        // A step that fails stops the fitting, not the showing.
        for (fails, done) in [
            ("monitor", vec!["monitor"]),
            ("frame", vec!["monitor", "frame"]),
            ("size", vec!["monitor", "frame", "size 992×736"]),
            (
                "position",
                vec!["monitor", "frame", "size 992×736", "position 16,16"],
            ),
        ] {
            let mut window = Fake::on(Some((area(0, 0, 1024, 768), 1.0)));
            window.fails = Some(fails);
            fit_and_show(&window, SHIPPED);
            assert_eq!(
                window.calls(),
                [done, vec!["show"]].concat(),
                "{fails} fails"
            );
        }
    }

    #[test]
    fn the_sizes_come_from_the_window_configuration() {
        let config: WindowConfig = serde_json::from_value(serde_json::json!({
            "width": 1280.0, "height": 820.0, "minWidth": 900.0, "minHeight": 600.0
        }))
        .unwrap();
        assert_eq!(sizes(&config), (PREFERRED, MINIMUM));
        // No minimum: the window is not made smaller than it asks for.
        let config: WindowConfig =
            serde_json::from_value(serde_json::json!({ "width": 1000.0, "height": 700.0 }))
                .unwrap();
        let asked = LogicalSize::new(1000.0, 700.0);
        assert_eq!(sizes(&config), (asked, asked));
    }

    /// The window this module fits is the one the app makes, hidden until
    /// fitted, and the sizes the tests above use are the shipped ones.
    #[test]
    fn the_shipped_window_starts_hidden_at_these_sizes() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = conf["app"]["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 1);
        let main = &windows[0];
        assert_eq!(main["label"], MAIN);
        assert_eq!(
            main["visible"], false,
            "shown by show_main once fitted, so it never jumps"
        );
        assert_eq!(
            (main["width"].as_f64(), main["height"].as_f64()),
            (Some(PREFERRED.width), Some(PREFERRED.height))
        );
        assert_eq!(
            (main["minWidth"].as_f64(), main["minHeight"].as_f64()),
            (Some(MINIMUM.width), Some(MINIMUM.height))
        );
    }
}
