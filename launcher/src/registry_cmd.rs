/* ============================================================
   File association - HKCU only, no admin rights needed.

   install:  HKCU\Software\Classes\MDStudio.md
               (default)            = "Markdown Document"
               DefaultIcon          = "<dir>\assets\icon.ico,0"
               shell\open\command   = "<dir>\MDStudio.exe" "%1"
             HKCU\Software\Classes\.md
               (default)            = MDStudio.md
               PrevExtDefault       = whatever handled .md before
               OpenWithProgids      += MDStudio.md

   remove:   puts PrevExtDefault back, drops our keys.

   The PrevExtDefault backup lives on the ProgId key itself, so the
   user's previous handler is never lost even if they uninstall
   later.
   ============================================================ */

use crate::win;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;

type HKEY = isize;
type LSTATUS = i32;

const HKEY_CURRENT_USER: HKEY = 0x8000_0001u32 as isize;
const KEY_READ: u32 = 0x0002_0019;
const KEY_WRITE: u32 = 0x0002_0006;
const KEY_ALL_ACCESS: u32 = 0x000F_003F;
const REG_SZ: u32 = 1;
const REG_OPTION_NON_VOLATILE: u32 = 0;
const ERROR_SUCCESS: i32 = 0;

#[link(name = "advapi32")]
extern "system" {
    fn RegCreateKeyExW(
        hkey: HKEY,
        sub: *const u16,
        reserved: u32,
        class: *const u16,
        options: u32,
        desired: u32,
        sa: *mut std::ffi::c_void,
        out: *mut HKEY,
        disposition: *mut u32,
    ) -> LSTATUS;
    fn RegOpenKeyExW(
        hkey: HKEY,
        sub: *const u16,
        reserved: u32,
        desired: u32,
        out: *mut HKEY,
    ) -> LSTATUS;
    fn RegSetValueExW(
        hkey: HKEY,
        name: *const u16,
        reserved: u32,
        ty: u32,
        data: *const u8,
        len: u32,
    ) -> LSTATUS;
    fn RegQueryValueExW(
        hkey: HKEY,
        name: *const u16,
        reserved: *mut u32,
        ty: *mut u32,
        data: *mut u8,
        len: *mut u32,
    ) -> LSTATUS;
    fn RegDeleteValueW(hkey: HKEY, name: *const u16) -> LSTATUS;
    fn RegCloseKey(hkey: HKEY) -> LSTATUS;
}

fn w(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}

fn open(sub: &str, access: u32) -> Option<Key> {
    let s = w(sub);
    let mut h: HKEY = 0;
    let r = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, s.as_ptr(), 0, access, &mut h) };
    if r == ERROR_SUCCESS {
        Some(Key(h))
    } else {
        None
    }
}

fn create(sub: &str) -> Option<Key> {
    let s = w(sub);
    let mut h: HKEY = 0;
    let mut disp = 0u32;
    let r = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            s.as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_ALL_ACCESS,
            std::ptr::null_mut(),
            &mut h,
            &mut disp,
        )
    };
    if r == ERROR_SUCCESS {
        Some(Key(h))
    } else {
        None
    }
}

fn get_str(key: &Key, name: Option<&str>) -> Option<String> {
    let n = name.map(w);
    let ptr = n.as_ref().map(|v| v.as_ptr()).unwrap_or(std::ptr::null());
    let mut size = 0u32;
    let mut ty = 0u32;
    let r = unsafe {
        RegQueryValueExW(key.0, ptr, std::ptr::null_mut(), &mut ty, std::ptr::null_mut(), &mut size)
    };
    if r != ERROR_SUCCESS || size == 0 {
        return None;
    }
    let mut buf = vec![0u8; size as usize + 2];
    let r = unsafe {
        RegQueryValueExW(key.0, ptr, std::ptr::null_mut(), &mut ty, buf.as_mut_ptr(), &mut size)
    };
    if r != ERROR_SUCCESS {
        return None;
    }
    let units: Vec<u16> = buf[..size as usize]
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|c| *c != 0)
        .collect();
    Some(String::from_utf16_lossy(&units))
}

fn set_str(key: &Key, name: Option<&str>, value: &str) -> bool {
    let n = name.map(w);
    let ptr = n.as_ref().map(|v| v.as_ptr()).unwrap_or(std::ptr::null());
    let mut data: Vec<u16> = OsStr::new(value).encode_wide().collect();
    data.push(0);
    let bytes: Vec<u8> = data.iter().flat_map(|u| u.to_le_bytes()).collect();
    unsafe {
        RegSetValueExW(
            key.0,
            ptr,
            0,
            REG_SZ,
            bytes.as_ptr(),
            bytes.len() as u32,
        ) == ERROR_SUCCESS
    }
}

fn del_value(key: &Key, name: &str) {
    let n = w(name);
    unsafe { RegDeleteValueW(key.0, n.as_ptr()) };
}

#[link(name = "shlwapi")]
extern "system" {
    /* Recursive delete: RegDeleteKeyW refuses keys that still have subkeys,
       and both our ProgId key and UserChoice do. */
    fn SHDeleteKeyW(hkey: HKEY, sub: *const u16) -> LSTATUS;
}

fn del_tree(sub: &str) {
    let s = w(sub);
    unsafe { SHDeleteKeyW(HKEY_CURRENT_USER, s.as_ptr()) };
}

/* ------------------------------------------------------------ */

const PROGID: &str = "MDStudio.md";
const CLASSES: &str = r"Software\Classes";
const EXT: &str = r".md";
const USER_CHOICE: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice";

fn prog_path() -> String {
    format!(r"{CLASSES}\{PROGID}")
}
fn ext_path() -> String {
    format!(r"{CLASSES}\{EXT}")
}

pub fn install(dir: &std::path::Path) -> i32 {
    let exe = dir.join("MDStudio.exe");
    let icon = dir.join("assets").join("icon.ico");
    let command = format!("\"{}\" \"%1\"", exe.display());

    if !exe.is_file() {
        win::message(&format!("MDStudio.exe was not found next to itself:\n\n{}", exe.display()));
        return 1;
    }

    let previous = open(&ext_path(), KEY_READ).and_then(|k| get_str(&k, None));

    let Some(prog) = create(&prog_path()) else {
        win::message("Could not create the MD Studio entry under HKEY_CURRENT_USER\\Software\\Classes.");
        return 1;
    };
    let ok = set_str(&prog, None, "Markdown Document")
        && create(&format!(r"{}\DefaultIcon", prog_path()))
            .map(|k| set_str(&k, None, &format!("{},0", icon.display())))
            .unwrap_or(false)
        && create(&format!(r"{}\shell\open\command", prog_path()))
            .map(|k| set_str(&k, None, &command))
            .unwrap_or(false);

    if !ok {
        win::message("Could not write the MD Studio ProgId.");
        return 1;
    }

    if let Some(prev) = previous.as_deref() {
        if !prev.is_empty() && prev != PROGID {
            set_str(&prog, Some("PrevExtDefault"), prev);
        }
    }

    let Some(ext) = create(&ext_path()) else {
        win::message("Could not open HKEY_CURRENT_USER\\Software\\Classes\\.md.");
        return 1;
    };
    set_str(&ext, None, PROGID);
    if let Some(owp) = create(&format!(r"{}\OpenWithProgids", ext_path())) {
        /* an empty (zero length) value is how Explorer records a ProgId there */
        let n = w(PROGID);
        unsafe {
            RegSetValueExW(owp.0, n.as_ptr(), 0, 3 /* REG_BINARY */, std::ptr::null(), 0);
        }
    }

    /* A "user choice" pin would override the registry. */
    let mut note = String::new();
    let pinned = open(USER_CHOICE, KEY_READ).and_then(|uc| get_str(&uc, Some("ProgId")));
    if let Some(pinned) = pinned {
        if pinned != PROGID {
            /* Deleting the whole UserChoice key is the only reliable way;
               Windows then falls back to the Classes default. */
            del_tree(USER_CHOICE);
            note = format!(
                "\n\nWindows had pinned .md to \"{pinned}\".\nThe pin was removed so MD Studio can take over.\nIf Windows asks, confirm the new default once."
            );
        }
    }

    refresh_icon_cache();

    win::message(&format!(
        "MD Studio is now the handler for .md files.\n\nHandler:\n{command}{note}\n\nDouble-click any .md file to check it."
    ));
    0
}

pub fn remove(_dir: &std::path::Path) -> i32 {
    let prev = open(&prog_path(), KEY_READ).and_then(|k| get_str(&k, Some("PrevExtDefault")));

    if let Some(ext) = open(&ext_path(), KEY_READ | KEY_WRITE) {
        if get_str(&ext, None).as_deref() == Some(PROGID) {
            match prev.as_deref() {
                Some(p) if !p.is_empty() => {
                    set_str(&ext, None, p);
                }
                _ => {
                    let n = w("");
                    unsafe { RegDeleteValueW(ext.0, n.as_ptr()) };
                }
            }
        }
    }

    if let Some(owp) = open(&format!(r"{}\OpenWithProgids", ext_path()), KEY_WRITE) {
        del_value(&owp, PROGID);
    }

    del_tree(&prog_path());
    refresh_icon_cache();

    let msg = match prev.as_deref() {
        Some(p) if !p.is_empty() => format!("The previous handler was restored: {p}\n\nYour files were not touched."),
        _ => String::from("The association was removed.\n\nYour files were not touched."),
    };
    win::message(&msg);
    0
}

fn refresh_icon_cache() {
    let sys = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let exe = std::path::Path::new(&sys).join("System32").join("ie4uinit.exe");
    if exe.is_file() {
        let _ = std::process::Command::new(&exe)
            .arg("-show")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .and_then(|mut c| c.wait());
    }
}
