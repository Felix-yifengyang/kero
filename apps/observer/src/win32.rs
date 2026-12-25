#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveWindow {
    pub app: String,
    pub title: String,
}

#[cfg(windows)]
mod imp {
    use super::ActiveWindow;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::path::Path;

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const TITLE_BUF_CHARS: usize = 512;
    const PATH_BUF_CHARS: usize = 1024;

    #[repr(C)]
    struct LastInputInfo {
        cb_size: u32,
        dw_time: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowTextW(hwnd: *mut c_void, buf: *mut u16, max_count: i32) -> i32;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, pid: *mut u32) -> u32;
        fn GetLastInputInfo(info: *mut LastInputInfo) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            handle: *mut c_void,
            flags: u32,
            buf: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn GetTickCount() -> u32;
    }

    fn read_process_name(pid: u32) -> String {
        if pid == 0 {
            return "unknown".to_string();
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return "unknown".to_string();
            }
            let mut buf = [0u16; PATH_BUF_CHARS];
            let mut size = PATH_BUF_CHARS as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok == 0 || size == 0 {
                return "unknown".to_string();
            }
            let full_path = String::from_utf16_lossy(&buf[..size as usize]);
            Path::new(&full_path)
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("unknown")
                .to_string()
        }
    }

    pub fn get_active_window() -> Option<ActiveWindow> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() {
                return None;
            }
            let mut title_buf = [0u16; TITLE_BUF_CHARS];
            let len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), TITLE_BUF_CHARS as i32);
            let title = if len > 0 {
                String::from_utf16_lossy(&title_buf[..len as usize])
                    .trim()
                    .to_string()
            } else {
                String::new()
            };
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            let app = read_process_name(pid);
            Some(ActiveWindow { app, title })
        }
    }

    pub fn get_idle_seconds() -> u64 {
        unsafe {
            let mut info = LastInputInfo {
                cb_size: size_of::<LastInputInfo>() as u32,
                dw_time: 0,
            };
            if GetLastInputInfo(&mut info) == 0 {
                return 0;
            }
            let now = GetTickCount();
            u64::from(now.wrapping_sub(info.dw_time) / 1000)
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::ActiveWindow;

    pub fn get_active_window() -> Option<ActiveWindow> {
        None
    }

    pub fn get_idle_seconds() -> u64 {
        0
    }
}

pub use imp::{get_active_window, get_idle_seconds};
