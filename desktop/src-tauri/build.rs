// Registers the app's commands, listed one per line, with the Tauri app manifest.
fn main() {
    test_manifest_link();
    println!("cargo:rerun-if-changed=commands.txt");
    let names: Vec<&'static str> = include_str!("commands.txt")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let commands: &'static [&'static str] = Box::leak(names.into_boxed_slice());
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("failed to run tauri-build");
}

// Links the common-controls v6 manifest into test binaries on Windows.
fn test_manifest_link() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    println!("cargo:rerun-if-changed=test-manifest.xml");
    let xml = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("test-manifest.xml");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
    match std::env::var("CARGO_CFG_TARGET_ENV").as_deref() {
        Ok("msvc") => {
            println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
            println!(
                "cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}",
                xml.display()
            );
        }
        _ => {
            let rc = out.join("test-manifest.rc");
            std::fs::write(
                &rc,
                format!(
                    "1 24 \"{}\"\n",
                    xml.display().to_string().replace('\\', "/")
                ),
            )
            .unwrap();
            let obj = out.join("test-manifest.o");
            let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap();
            let status = std::process::Command::new(format!("{arch}-w64-mingw32-windres"))
                .arg(&rc)
                .arg("-O")
                .arg("coff")
                .arg("-o")
                .arg(&obj)
                .status()
                .expect("run windres");
            assert!(status.success(), "windres failed on the test manifest");
            println!("cargo:rustc-link-arg-tests={}", obj.display());
        }
    }
}
