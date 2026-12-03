/* ============================================================
   Single instance.

   Problem: Chrome creates a separate page instance for every
   --app window, so two double-clicks would leave two independent
   MD Studio windows that know nothing about each other.

   Scheme (named pipe):
     - the first process creates the pipe server
       \\.\pipe\MDStudio.v1 and parks in accept(); it is our
       "server" and lives as long as the window does;
     - a later process leaves the payload in %TEMP%\mdstudio.handover,
       writes "OPEN" into the pipe and exits - a few milliseconds;
     - the server rewrites pending.js from that payload with a fresh
       token, and the page notices it by polling pending.js (on focus,
       on visibility change, and on a slow timer).
     - the server exits together with the window: while waiting for a
       client it checks whether any visible window titled "MD Studio"
       still exists, so no process is left behind.

   A stale pipe (server killed) fails to connect, so a crash can
   never block opening files.
   ============================================================ */

use crate::win;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use std::time::Duration;

pub const PIPE_NAME: &str = r"\\.\pipe\MDStudio.v1";
pub const HANDOVER_FILE: &str = "mdstudio.handover";

#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(
        name: *const u16,
        open_mode: u32,
        pipe_mode: u32,
        max_instances: u32,
        out_buf: u32,
        in_buf: u32,
        timeout: u32,
        sa: *mut std::ffi::c_void,
    ) -> isize;
    fn ConnectNamedPipe(h: isize, overlapped: *mut std::ffi::c_void) -> i32;
    fn DisconnectNamedPipe(h: isize) -> i32;
    fn ReadFile(h: isize, buf: *mut u8, n: u32, read: *mut u32, ov: *mut std::ffi::c_void) -> i32;
    fn WriteFile(h: isize, buf: *const u8, n: u32, written: *mut u32, ov: *mut std::ffi::c_void) -> i32;
    fn FlushFileBuffers(h: isize) -> i32;
    fn CreateFileW(
        name: *const u16,
        access: u32,
        share: u32,
        sa: *mut std::ffi::c_void,
        creation: u32,
        flags: u32,
        template: isize,
    ) -> isize;
    fn CloseHandle(h: isize) -> i32;
    fn GetLastError() -> u32;
    fn WaitNamedPipeW(name: *const u16, timeout: u32) -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

const INVALID: isize = -1;

/* PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE */
const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
const PIPE_NOWAIT: u32 = 0x0000_0001;
const PIPE_UNLIMITED_INSTANCES: u32 = 255;
const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x0000_0008;

const GENERIC_WRITE: u32 = 0x4000_0000;
const OPEN_EXISTING: u32 = 3;
const ERROR_PIPE_BUSY: u32 = 231;
const ERROR_PIPE_CONNECTED: u32 = 535;

/* ------------------------------------------------------------
   Temporary files shared between the two processes
   ------------------------------------------------------------ */

fn temp_file(name: &str) -> std::path::PathBuf {
    let mut p = std::env::temp_dir();
    p.push(name);
    p
}

/// Remove the payload left by the last hand-over. Called when the server
/// retires, so a stale payload can never be picked up by a fresh launch.
pub fn clear_state() {
    let _ = std::fs::remove_file(temp_file(HANDOVER_FILE));
}

/// Blank out pending.js. It holds the full text of whatever was opened,
/// base64-encoded, so leaving it behind would keep a copy of the user's
/// document on disk - and a copy that git would happily commit.
fn blank_pending(dir: &std::path::Path) {
    let _ = std::fs::write(
        dir.join("pending.js"),
        b"window.__MD_OPEN__ = null;\n",
    );
}

/* ------------------------------------------------------------
   Client side: is a server there, and can we talk to it?
   ------------------------------------------------------------ */

pub fn find_server() -> bool {
    let name = wide(PIPE_NAME);
    /* FILE_FLAG_OVERLAPPED not used: WaitNamedPipe + CreateFile is enough */
    if unsafe { WaitNamedPipeW(name.as_ptr(), 0) } != 0 {
        return true;
    }
    if unsafe { GetLastError() } != ERROR_PIPE_BUSY {
        return false;
    }
    /* busy == a server exists and is serving someone */
    true
}

pub fn hand_off(name: &str, path: Option<&str>, b64: Option<&str>) -> bool {
    if !find_server() {
        return false;
    }

    let tmp = temp_file(HANDOVER_FILE);
    let payload = match (b64, path) {
        (Some(b), Some(p)) => format!("{name}\n{p}\n{b}"),
        _ => String::new(),
    };
    if std::fs::write(&tmp, payload.as_bytes()).is_err() {
        return false;
    }

    let pipe_name = wide(PIPE_NAME);
    if unsafe { WaitNamedPipeW(pipe_name.as_ptr(), 1500) } == 0 {
        return false;
    }
    let h = unsafe {
        CreateFileW(
            pipe_name.as_ptr(),
            GENERIC_WRITE,
            0,
            std::ptr::null_mut(),
            OPEN_EXISTING,
            0,
            0,
        )
    };
    if h == INVALID {
        return false;
    }
    let line = b"OPEN\n";
    let mut written = 0u32;
    let ok = unsafe { WriteFile(h, line.as_ptr(), line.len() as u32, &mut written, std::ptr::null_mut()) } != 0;
    unsafe {
        FlushFileBuffers(h);
        CloseHandle(h);
    }
    ok
}

/* ------------------------------------------------------------
   Server side
   ------------------------------------------------------------ */

fn create_pipe(first: bool) -> isize {
    let name = wide(PIPE_NAME);
    let mode = if first {
        PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE
    } else {
        PIPE_ACCESS_DUPLEX
    };
    unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            mode,
            /* PIPE_NOWAIT makes ConnectNamedPipe return at once, which is
               what lets the loop check whether the window still exists. */
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            512,
            512,
            0,
            std::ptr::null_mut(),
        )
    }
}

fn read_line(h: isize) -> String {
    let mut buf = [0u8; 256];
    /* NOWAIT mode: the client may not have written yet, so give it a
       short window before deciding there is nothing to read. */
    for _ in 0..50 {
        let mut got = 0u32;
        let ok = unsafe { ReadFile(h, buf.as_mut_ptr(), buf.len() as u32, &mut got, std::ptr::null_mut()) } != 0;
        if ok && got > 0 {
            return String::from_utf8_lossy(&buf[..got as usize]).trim().to_string();
        }
        /* ERROR_NO_DATA (232) / ERROR_PIPE_NOT_CONNECTED (233): wait, retry */
        std::thread::sleep(Duration::from_millis(10));
    }
    String::new()
}

/// Park here while the window is open; exit when it closes.
pub fn serve(dir: PathBuf) -> ! {
    let mut first = true;
    let mut seen = false;                  /* has the window ever appeared? */
    let started = std::time::Instant::now();

    loop {
        let h = create_pipe(first);
        first = false;

        if h == INVALID {
            /* Another server won the FIRST_PIPE_INSTANCE race: not us. */
            win::quick_exit(0);
        }

        /* NOWAIT mode: ConnectNamedPipe answers at once, so poll it while
           watching whether the window is still on screen. */
        loop {
            let r = unsafe { ConnectNamedPipe(h, std::ptr::null_mut()) };
            if r != 0 {
                break;
            }
            let err = unsafe { GetLastError() };
            if err == ERROR_PIPE_CONNECTED {
                break;
            }

            /* Give the browser time to create the window before judging -
               but only until it has been seen once. After that a missing
               window means the user closed it, and we retire immediately
               instead of waiting out the grace period. */
            let alive = window_exists();
            if alive { seen = true; }
            let grace = if seen { 0 } else { 25 };
            if started.elapsed() > Duration::from_secs(grace) && !alive {
                unsafe { CloseHandle(h) };
                clear_state();
                blank_pending(&dir);
                win::quick_exit(0);
            }
            std::thread::sleep(Duration::from_millis(400));
        }

        let msg = read_line(h);
        unsafe {
            DisconnectNamedPipe(h);
            CloseHandle(h);
        }

        if msg == "OPEN" {
            if let Ok(payload) = std::fs::read_to_string(temp_file(HANDOVER_FILE)) {
                if !payload.trim().is_empty() {
                    let mut it = payload.splitn(3, '\n');
                    let name = it.next().unwrap_or("Untitled.md");
                    let path = it.next();
                    let b64 = it.next();
                    let token = win::token();

                    /* The page polls pending.js on focus / visibility
                       change and on a slow timer. Rewriting it atomically
                       with a fresh token is all the page needs. */
                    let _ = crate::write_pending(&dir, &token, name, path, b64);
                }
            }
        }

        std::thread::sleep(Duration::from_millis(30));
    }
}

/* ------------------------------------------------------------
   Liveness.

   The helper must not outlive the window, or every launch would leave
   a process behind. We cannot ask the page to write a file (a file://
   page may not do that), so we watch the filesystem instead: the page
   keeps a value in localStorage, but that is not visible from outside.

   The reliable signal is the chromeless window itself. Chrome's --app
   window has a unique title ("MD Studio"), and EnumWindows can tell us
   whether any visible window with that title still exists. If it is
   gone, the page is gone too - exit.
   ------------------------------------------------------------ */

pub const WINDOW_TITLE: &str = "MD Studio";

fn window_exists() -> bool {
    #[repr(C)]
    struct ENUMDATA {
        found: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(cb: extern "system" fn(isize, isize) -> i32, param: isize) -> i32;
        fn IsWindowVisible(h: isize) -> i32;
        fn GetWindowTextW(h: isize, buf: *mut u16, len: i32) -> i32;
        fn GetWindowTextLengthW(h: isize) -> i32;
    }

    extern "system" fn cb(h: isize, param: isize) -> i32 {
        unsafe {
            let data = &mut *(param as *mut ENUMDATA);
            if IsWindowVisible(h) == 0 {
                return 1;
            }
            let len = GetWindowTextLengthW(h);
            if len <= 0 || len > 512 {
                return 1;
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let n = GetWindowTextW(h, buf.as_mut_ptr(), len + 1);
            if n > 0 {
                let title = String::from_utf16_lossy(&buf[..n as usize]);
                if title.contains(WINDOW_TITLE) {
                    data.found = 1;
                    return 0; /* stop enumerating */
                }
            }
            1
        }
    }

    let mut data = ENUMDATA { found: 0 };
    unsafe { EnumWindows(cb, &mut data as *mut ENUMDATA as isize) };
    data.found == 1
}
