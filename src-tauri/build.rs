fn main() {
    // Lets tests find the engine binary downloaded for this target
    // (src-tauri/binaries/stockfish-<target-triple>).
    println!(
        "cargo:rustc-env=EIGHTH_RANK_TARGET_TRIPLE={}",
        std::env::var("TARGET").expect("cargo sets TARGET for build scripts")
    );
    // ONNX Runtime's prebuilt macOS library (its CoreML part) calls
    // __isPlatformVersionAtLeast, which Rust's std provides; release builds
    // (LTO) drop std's copy because no Rust code calls it, and linking fails
    // ("Undefined symbols ... ___isPlatformVersionAtLeast"). Clang's own
    // runtime library has it: link that on macOS.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-fapple-link-rtlib");
    }
    tauri_build::build()
}
