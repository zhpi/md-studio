fn main() {
    println!("cargo:rerun-if-changed=build.rs");

    /* Embed the icon and version info into the exe (resources are optional:
       the build still succeeds if windres or the resource script is missing). */
    #[cfg(windows)]
    {
        let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
        let ico = out.join("icon.ico");

        let src = std::path::Path::new("..").join("assets").join("icon.ico");
        if src.exists() {
            let _ = std::fs::copy(&src, &ico);
        } else if !ico.exists() {
            return;
        }

        /* rc.exe and windres both accept forward slashes in the ICON path,
           and that avoids escape-sequence trouble inside the string. */
        let ico_win = ico.display().to_string().replace('\\', "/");

        let rc = out.join("app.rc");
        let script = format!(
            r#"IDI_ICON1 ICON "{ico}"
1 VERSIONINFO
FILEVERSION 1,0,0,0
PRODUCTVERSION 1,0,0,0
FILEOS 0x4
FILETYPE 0x1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904E4"
    BEGIN
      VALUE "FileDescription", "MD Studio"
      VALUE "FileVersion", "1.0.0"
      VALUE "InternalName", "MDStudio"
      VALUE "OriginalFilename", "MDStudio.exe"
      VALUE "ProductName", "MD Studio"
      VALUE "ProductVersion", "1.0.0"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1252
  END
END
"#,
            ico = ico_win
        );
        std::fs::write(&rc, script).ok();

        /* Locate a resource compiler. windres (MinGW) comes first because it
           is what GCC users usually have; then rc.exe from a Windows SDK. */
        let mut windres: Option<String> = None;
        if std::process::Command::new("windres")
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
        {
            windres = Some("windres".to_string());
        }

        /* Common places windres lives when it is not on PATH. */
        if windres.is_none() {
            for root in [r"D:\mingw64\bin", r"C:\mingw64\bin", r"C:\msys64\mingw64\bin"] {
                let p = std::path::Path::new(root).join("windres.exe");
                if p.is_file() {
                    windres = Some(p.display().to_string());
                    break;
                }
            }
        }

        /* Fall back to the Windows SDK. */
        if windres.is_none() {
            let kits = std::path::Path::new(r"C:\Program Files (x86)\Windows Kits\10\bin");
            if let Ok(entries) = std::fs::read_dir(kits) {
                let mut versions: Vec<_> = entries
                    .flatten()
                    .filter(|e| e.path().is_dir())
                    .map(|e| e.path())
                    .collect();
                versions.sort();
                versions.reverse();
                for v in versions {
                    let p = v.join("x64").join("windres.exe");
                    if p.exists() {
                        windres = Some(p.display().to_string());
                        break;
                    }
                }
            }
        }

        let Some(wr) = windres else {
            println!("cargo:warning=no resource compiler - building without icon/version info");
            return;
        };
        let obj = out.join("app.res.o");
        let status = std::process::Command::new(&wr)
            .arg("-I")
            .arg(&out)
            .arg(&rc)
            .arg("-O")
            .arg("coff")
            .arg("-F")
            .arg("pe-x86-64")
            .arg("-o")
            .arg(&obj)
            .output();

        match status {
            Ok(s) if s.status.success() => {
                println!("cargo:rustc-link-arg={}", obj.display());
            }
            Ok(s) => {
                println!(
                    "cargo:warning=windres failed; building without icon/version info: {}",
                    String::from_utf8_lossy(&s.stderr).trim()
                );
            }
            Err(e) => {
                println!("cargo:warning=could not run windres ({e}); building without icon");
            }
        }
    }
}
