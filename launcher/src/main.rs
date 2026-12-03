#![windows_subsystem = "windows"]

/* ============================================================
   MD Studio launcher
   ------------------------------------------------------------
   This is the only native piece of the app. It does four things:

     1. reads the .md file that Explorer handed over (argv[1])
     2. writes its content into pending.js, because a file:// page
        is not allowed to read a local path on its own
     3. starts Chrome/Edge in --app mode pointing at index.html
     4. `--install` / `--remove` write the HKCU file association

   Without arguments it behaves like a normal launch (or hands the
   file to an already running MD Studio window).

   Built as a GUI subsystem binary: no console window flashes.
   ============================================================ */

mod registry_cmd;
mod single;
mod win;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use std::path::{Path, PathBuf};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut files: Vec<PathBuf> = Vec::new();
    let mut no_launch = false;
    let mut install = false;
    let mut remove = false;
    let mut force_new = false;

    for a in &args {
        let lower = a.to_ascii_lowercase();
        match lower.as_str() {
            "--install" => install = true,
            "--remove" | "--uninstall" => remove = true,
            "--no-launch" => no_launch = true,
            "--new" | "--new-window" => force_new = true,
            _ if a.starts_with('-') => { /* ignore unknown flags */ }
            _ => files.push(PathBuf::from(a)),
        }
    }

    let dir = win::exe_dir();

    if install || remove {
        let code = if install { registry_cmd::install(&dir) } else { registry_cmd::remove(&dir) };
        std::process::exit(code);
    }

    /* ---- 1. one target file (Explorer passes a single "%1") ---- */
    let target = files.iter().find(|p| p.is_file()).cloned();

    let (name, path, b64) = match &target {
        Some(p) => {
            let full = win::canonical(p);
            match std::fs::read(&full) {
                Ok(bytes) => {
                    let name = full
                        .file_name()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| "Untitled.md".to_string());
                    (name, Some(full.display().to_string()), Some(B64.encode(&bytes)))
                }
                Err(_) => (String::from("Untitled.md"), None, None),
            }
        }
        None => (String::from("Untitled.md"), None, None),
    };

    /* ---- 2. hand it to a running instance, if there is one ---- */
    if !force_new && !no_launch {
        if single::hand_off(&name, path.as_deref(), b64.as_deref()) {
            return;
        }
    }

    /* ---- 3. write pending.js ---- */
    let token = win::token();
    if let Err(e) = write_pending(&dir, &token, &name, path.as_deref(), b64.as_deref()) {
        win::message(&format!("MD Studio could not prepare the hand-over file:\n\n{e}"));
        std::process::exit(2);
    }

    if no_launch {
        return;
    }

    /* ---- 4. open the window ---- */
    /* A cache-busting query on index.html, plus the ?v= tags inside it,
       means an updated page is picked up the moment the window is
       reopened. Without this a --app window keeps serving whatever the
       browser cached, and there is no reload button to force it. */
    let mut url = win::file_url(&dir.join("index.html"));
    url.push_str("?v=");
    url.push_str(&token);
    if !open_window(&url) {
        win::message(
            "MD Studio needs Google Chrome or Microsoft Edge to display its window.\n\n\
             No Chrome / Edge installation was found. Install one of them and try again.",
        );
        std::process::exit(3);
    }

    /* ---- 5. if we are the first window, take the single-instance role ---- */
    if !force_new {
        single::serve(dir);
    }
}

/* ------------------------------------------------------------
   pending.js
   ------------------------------------------------------------ */

fn js_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn pending_js(token: &str, name: &str, path: Option<&str>, b64: Option<&str>) -> String {
    let mut s = String::from("window.__MD_OPEN__ = { t: ");
    s.push_str(&js_string(token));
    if let (Some(b), Some(p)) = (b64, path) {
        s.push_str(", name: ");
        s.push_str(&js_string(name));
        s.push_str(", path: ");
        s.push_str(&js_string(p));
        s.push_str(", b64: ");
        s.push_str(&js_string(b));
    }
    s.push_str(" };\n");
    s
}

fn write_pending(
    dir: &Path,
    token: &str,
    name: &str,
    path: Option<&str>,
    b64: Option<&str>,
) -> std::io::Result<()> {
    let js = pending_js(token, name, path, b64);
    let file = dir.join("pending.js");
    let tmp = dir.join("pending.js.tmp");

    /* Write through a temp file: the browser page may be reading the old
       one at the same moment, and a half-written hand-over would break it. */
    std::fs::write(&tmp, js.as_bytes())?;
    match std::fs::rename(&tmp, &file) {
        Ok(()) => Ok(()),
        Err(_) => {
            /* rename can fail if the target is locked; fall back to copy */
            std::fs::write(&file, js.as_bytes())?;
            let _ = std::fs::remove_file(&tmp);
            Ok(())
        }
    }
}

/* ------------------------------------------------------------
   browser lookup + --app launch
   ------------------------------------------------------------ */

fn browser_candidates() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = Vec::new();

    if let Some(pf) = std::env::var_os("ProgramFiles") {
        let pf = PathBuf::from(pf);
        v.push(pf.join(r"Google\Chrome\Application\chrome.exe"));
        v.push(pf.join(r"Microsoft\Edge\Application\msedge.exe"));
    }
    if let Some(pf86) = std::env::var_os("ProgramFiles(x86)") {
        let pf = PathBuf::from(pf86);
        v.push(pf.join(r"Google\Chrome\Application\chrome.exe"));
        v.push(pf.join(r"Microsoft\Edge\Application\msedge.exe"));
    }
    if let Some(la) = std::env::var_os("LOCALAPPDATA") {
        v.push(PathBuf::from(la).join(r"Google\Chrome\Application\chrome.exe"));
    }
    v
}

fn find_browser() -> Option<PathBuf> {
    browser_candidates().into_iter().find(|p| p.is_file())
}

fn open_window(url: &str) -> bool {
    if let Some(exe) = find_browser() {
        let arg = format!("--app={url}");
        let spawned = std::process::Command::new(&exe)
            .arg(&arg)
            .arg("--window-size=1400,920")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        return spawned.is_ok();
    }

    /* Last resort: let the shell pick the default browser. */
    win::shell_open(url)
}
