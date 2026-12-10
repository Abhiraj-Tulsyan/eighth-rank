fn main() {
    // Lets tests find the engine binary downloaded for this target
    // (src-tauri/binaries/stockfish-<target-triple>).
    println!(
        "cargo:rustc-env=EIGHTH_RANK_TARGET_TRIPLE={}",
        std::env::var("TARGET").expect("cargo sets TARGET for build scripts")
    );
    tauri_build::build()
}
