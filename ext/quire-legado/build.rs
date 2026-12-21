use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const VERSION: &str = "v0.6.1";

#[path = "windows_prebuilt.rs"]
mod windows_prebuilt;

fn main() {
    println!("cargo::rustc-check-cfg=cfg(legado_prebuilt)");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=windows_prebuilt.rs");
    println!("cargo:rerun-if-env-changed=LEGADO_ENGINE_LIB");
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let artifact = match (os.as_str(), arch.as_str()) {
        ("linux", "x86_64") => Some("linux-x64"),
        ("macos", "x86_64") => Some("macos-x64"),
        ("macos", "aarch64") => Some("macos-arm64"),
        ("ios", "aarch64") => Some("ios-arm64"),
        ("android", "aarch64") => Some("android-arm64"),
        ("android", "arm") => Some("android-armv7"),
        ("android", "x86_64") => Some("android-x64"),
        ("windows", "x86_64") => Some("windows-x64"),
        _ => None,
    };
    let Some(artifact) = artifact else {
        return;
    };
    println!("cargo:rustc-cfg=legado_prebuilt");
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let raw = find_or_fetch(artifact, &out);
    let lib = localize_quickjs(&raw, artifact, &out);
    println!("cargo:rustc-link-search=native={}", lib.display());
    println!("cargo:rustc-link-lib=static=legado_engine");
    match os.as_str() {
        "linux" => {
            for name in ["pthread", "dl", "m"] {
                println!("cargo:rustc-link-lib={name}");
            }
        }
        "android" => {
            for name in ["log", "dl", "m"] {
                println!("cargo:rustc-link-lib={name}");
            }
        }
        "macos" | "ios" => {
            println!("cargo:rustc-link-lib=framework=CoreFoundation");
            println!("cargo:rustc-link-lib=framework=Security");
            println!("cargo:rustc-link-lib=framework=SystemConfiguration");
        }
        "windows" => {
            for name in ["advapi32", "bcrypt", "ntdll", "userenv", "ws2_32"] {
                println!("cargo:rustc-link-lib={name}");
            }
        }
        _ => {}
    }
}

fn cache_dir(artifact: &str) -> PathBuf {
    let base = env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache")))
        .unwrap_or_else(|| env::temp_dir());
    base.join("quire-legado").join(VERSION).join(artifact)
}

fn static_lib_name(artifact: &str) -> &'static str {
    if artifact == "windows-x64" {
        "legado_engine.lib"
    } else {
        "liblegado_engine.a"
    }
}

fn find_or_fetch(artifact: &str, out: &Path) -> PathBuf {
    if let Some(path) = env::var_os("LEGADO_ENGINE_LIB") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return path;
        }
    }
    if let Ok(manifest) = env::var("CARGO_MANIFEST_DIR") {
        let sibling = Path::new(&manifest)
            .parent()
            .and_then(Path::parent)
            .and_then(Path::parent)
            .map(|workspace| workspace.join("legado-engine/target/release/liblegado_engine.a"));
        if let Some(sibling) = sibling {
            if sibling.is_file() {
                println!("cargo:rerun-if-changed={}", sibling.display());
                return sibling;
            }
        }
    }
    let dir = cache_dir(artifact);
    let lib_name = static_lib_name(artifact);
    let raw = dir.join(format!("raw-{lib_name}"));
    if raw.is_file() {
        return raw;
    }
    let _ = fs::create_dir_all(&dir);
    let archive = dir.join(format!("legado-engine-{artifact}.tar.gz"));
    let extract = dir.join("extract");
    let _ = fs::create_dir_all(&extract);
    let url = format!(
        "https://github.com/Laic7092/legado-engine/releases/download/{VERSION}/legado-engine-{artifact}.tar.gz"
    );
    println!("cargo:warning=downloading legado-engine {VERSION} {artifact} release");
    let status = Command::new("curl")
        .args(["-fL", "--retry", "2", "-o"])
        .arg(&archive)
        .arg(&url)
        .status();
    if matches!(status, Ok(s) if s.success()) {
        let _ = Command::new("tar")
            .arg("-xzf")
            .arg(&archive)
            .arg("-C")
            .arg(&extract)
            .arg("--strip-components=1")
            .status();
        let _ = fs::remove_file(&archive);
        let extracted = extract.join(lib_name);
        if extracted.is_file() {
            let _ = fs::copy(&extracted, &raw);
        }
    }
    let _ = fs::remove_dir_all(&extract);
    if raw.is_file() {
        return raw;
    }
    let _ = out;
    panic!(
        "legado-engine release {VERSION} ({artifact}) not found.\nDownload it from {url}\nor set LEGADO_ENGINE_LIB to the static library path."
    );
}

fn localize_quickjs(raw: &Path, artifact: &str, out: &Path) -> PathBuf {
    let cache = cache_dir(artifact);
    let renamed = cache.join(static_lib_name(artifact));
    if !matches!(artifact, "linux-x64" | "macos-x64" | "macos-arm64") {
        let marker = cache.join("quickjs-symbols-v3");
        let fresh = renamed.is_file()
            && marker.is_file()
            && match (fs::metadata(raw), fs::metadata(&renamed)) {
                (Ok(raw_meta), Ok(renamed_meta)) => match (raw_meta.modified(), renamed_meta.modified()) {
                    (Ok(raw_time), Ok(renamed_time)) => renamed_time >= raw_time,
                    _ => false,
                },
                _ => false,
            };
        if !fresh {
            let _ = fs::create_dir_all(&cache);
            if let Err(error) = fs::copy(raw, &renamed) {
                panic!("failed to cache legado-engine {}: {error}", artifact);
            }
            if artifact == "windows-x64" {
                if let Err(error) = windows_prebuilt::prepare(&renamed) {
                    panic!("failed to prepare legado-engine {}: {error}", artifact);
                }
            }
            let _ = fs::write(&marker, "rename+weak\n");
        }
        return cache;
    }
    let _ = fs::create_dir_all(&cache);
    let tool = ["objcopy", "llvm-objcopy"]
        .into_iter()
        .find(|tool| Command::new(tool).arg("--version").output().is_ok());
    if let Some(tool) = tool {
        let marker = cache.join("quickjs-symbols-v3");
        if renamed.is_file() && marker.is_file() {
            if let (Ok(raw_meta), Ok(renamed_meta)) = (fs::metadata(raw), fs::metadata(&renamed)) {
                if let (Ok(raw_time), Ok(renamed_time)) = (raw_meta.modified(), renamed_meta.modified()) {
                    if renamed_time >= raw_time {
                        return cache;
                    }
                }
            }
        }
        let work_dir = out.join("renamed");
        let _ = fs::create_dir_all(&work_dir);
        let work = work_dir.join("liblegado_engine.a");
        if fs::copy(raw, &work).is_ok() {
            let nm = Command::new("nm")
                .args(["-g", "--defined-only", "-A"])
                .arg(raw)
                .output();
            let mut map = String::new();
            if let Ok(nm) = nm {
                let text = String::from_utf8_lossy(&nm.stdout);
                let mut seen = std::collections::BTreeSet::new();
                for line in text.lines() {
                    let is_c_member = line.contains("-quickjs.o:")
                        || line.contains("-libregexp.o:")
                        || line.contains("-libunicode.o:")
                        || line.contains("-cutils.o:")
                        || line.contains("-libbf.o:")
                        || line.contains("-dtoa.o:");
                    if !is_c_member {
                        continue;
                    }
                    let Some(symbol) = line.split_whitespace().last() else {
                        continue;
                    };
                    if symbol.is_empty() || symbol.starts_with("legado_") || !seen.insert(symbol.to_string()) {
                        continue;
                    }
                    map.push_str(symbol);
                    map.push(' ');
                    map.push_str("legado_qjs_");
                    map.push_str(symbol);
                    map.push('\n');
                }
            }
            let map_path = out.join("qjs-symbols.txt");
            let renamed_ok = if !map.is_empty() && fs::write(&map_path, &map).is_ok() {
                matches!(
                    Command::new(tool)
                        .arg(format!("--redefine-syms={}", map_path.display()))
                        .arg(&work)
                        .status(),
                    Ok(s) if s.success()
                )
            } else {
                map.is_empty()
            };
            if renamed_ok {
                let weakened = Command::new(tool)
                    .arg("--weaken-symbol=rust_eh_personality")
                    .arg(&work)
                    .status();
                if matches!(weakened, Ok(s) if s.success()) && fs::copy(&work, &renamed).is_ok() {
                    let _ = fs::write(&marker, "rename+weak\n");
                    return cache;
                }
            }
        }
        return work_dir;
    }
    if raw != renamed {
        let _ = fs::create_dir_all(&cache);
        let _ = fs::copy(raw, &renamed);
    }
    cache
}
