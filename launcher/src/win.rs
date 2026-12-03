/* ============================================================
   Minimal Win32 layer - only what the launcher needs.

   We hand-declare the handful of kernel32 / shell32 / user32 /
   advapi32 entry points instead of pulling a large crate in, so
   the release binary stays small and the dependency tree empty.
   ============================================================ */

#![allow(non_snake_case, non_camel_case_types)]

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

pub type HWND = isize;
pub type HANDLE = isize;

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleFileNameW(h: HANDLE, buf: *mut u16, len: u32) -> u32;
    fn GetSystemTimeAsFileTime(t: *mut u64);
    fn GetCurrentProcessId() -> u32;
    fn GetTickCount() -> u32;
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: HWND,
        op: *const u16,
        file: *const u16,
        params: *const u16,
        dir: *const u16,
        show: i32,
    ) -> isize;
}

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: HWND, text: *const u16, caption: *const u16, kind: u32) -> i32;
}

pub fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Absolute directory that contains the running exe.
pub fn exe_dir() -> PathBuf {
    let mut buf = vec![0u16; 32768];
    let n = unsafe { GetModuleFileNameW(0, buf.as_mut_ptr(), buf.len() as u32) } as usize;
    let s = String::from_utf16_lossy(&buf[..n]);
    let p = PathBuf::from(s);
    p.parent().map(|d| d.to_path_buf()).unwrap_or_else(|| p)
}

/// Absolute, normalised path. The `\\?\` prefix is stripped because the
/// page displays this string, and that prefix looks like noise there.
pub fn canonical(p: &Path) -> PathBuf {
    std::fs::canonicalize(p)
        .map(|q| {
            let s = q.display().to_string();
            /* \\?\C:\a  ->  C:\a      (verbatim)
               \\?\UNC\srv\share\a  ->  \\srv\share\a */
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                PathBuf::from(format!(r"\\{rest}"))
            } else if let Some(rest) = s.strip_prefix(r"\\?\") {
                PathBuf::from(rest)
            } else {
                q
            }
        })
        .unwrap_or_else(|_| {
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                std::env::current_dir().unwrap_or_default().join(p)
            }
        })
}

/// file:///D:/a/b/index.html
pub fn file_url(p: &Path) -> String {
    let mut s = p.display().to_string().replace('\\', "/");
    if !s.starts_with('/') {
        s.insert(0, '/');
    }
    let mut out = String::with_capacity(s.len() + 8);
    out.push_str("file://");
    for ch in s.chars() {
        match ch {
            ' ' => out.push_str("%20"),
            '#' => out.push_str("%23"),
            '%' => out.push_str("%25"),
            '?' => out.push_str("%3F"),
            c => out.push(c),
        }
    }
    out
}

pub fn message(text: &str) {
    let t = wide(text);
    let c = wide("MD Studio");
    unsafe { MessageBoxW(0, t.as_ptr(), c.as_ptr(), 0x0000_0040 /* MB_ICONINFORMATION */) };
}

pub fn shell_open(url: &str) -> bool {
    let op = wide("open");
    let f = wide(url);
    let r = unsafe { ShellExecuteW(0, op.as_ptr(), f.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
    r > 32
}

/// A token that differs on every launch (used to spot stale hand-overs).
pub fn token() -> String {
    let mut ft: u64 = 0;
    unsafe { GetSystemTimeAsFileTime(&mut ft) };
    let pid = unsafe { GetCurrentProcessId() };
    let tick = unsafe { GetTickCount() };
    format!("{ft:x}{pid:x}{tick:x}")
}

/// Hard-exit without running destructors (the exit code is all that matters).
pub fn quick_exit(code: i32) -> ! {
    std::process::exit(code)
}

