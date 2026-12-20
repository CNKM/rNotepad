use super::UserEvent;
use tao::event_loop::EventLoopProxy;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, GENERIC_WRITE, INVALID_HANDLE_VALUE,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_FLAG_FIRST_PIPE_INSTANCE,
    FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, PIPE_ACCESS_INBOUND,
};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, WaitNamedPipeW, PIPE_READMODE_BYTE,
    PIPE_TYPE_BYTE, PIPE_WAIT,
};

/// `\\.\pipe\rNotepad-<user>`: one pipe per logged-in user.
fn pipe_name() -> Vec<u16> {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".to_string());
    format!("\\\\.\\pipe\\rNotepad-{}", user)
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect()
}

/// Hands `paths` to the instance that is already running.
/// Returns true when another instance took them (the caller should exit).
pub fn try_hand_off(paths: &[String]) -> bool {
    let name = pipe_name();
    for attempt in 0..15 {
        let res = unsafe {
            CreateFileW(
                PCWSTR(name.as_ptr()),
                GENERIC_WRITE.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        };
        match res {
            Ok(h) => {
                let mut buf =
                    serde_json::to_vec(&serde_json::json!({ "paths": paths })).unwrap_or_default();
                buf.push(b'\n');
                let mut written = 0u32;
                unsafe {
                    let _ = WriteFile(h, Some(&buf), Some(&mut written), None);
                    let _ = CloseHandle(h);
                }
                return true;
            }
            Err(e) => {
                // 0x80070002 = ERROR_FILE_NOT_FOUND: no other instance is listening.
                if attempt == 0 && e.code().0 as u32 == 0x8007_0002 {
                    return false;
                }
                // Busy (another client is being served) or still starting up: wait a bit.
                unsafe {
                    let _ = WaitNamedPipeW(PCWSTR(name.as_ptr()), 300);
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
    }
    false
}

/// Creates the pipe and starts the thread that forwards incoming file lists to the UI.
/// Returns false when another instance already owns the pipe.
pub fn start_server(proxy: EventLoopProxy<UserEvent>) -> bool {
    let name = pipe_name();
    let h = unsafe {
        CreateNamedPipeW(
            PCWSTR(name.as_ptr()),
            PIPE_ACCESS_INBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            1,
            0,
            4096,
            0,
            None,
        )
    };
    if h == INVALID_HANDLE_VALUE {
        return false;
    }
    // HANDLE is not Send; pass the raw value and rebuild it inside the thread.
    let raw_handle = h.0 as usize;
    std::thread::spawn(move || {
        let h = windows::Win32::Foundation::HANDLE(raw_handle as *mut core::ffi::c_void);
        loop {
        let connected = unsafe { ConnectNamedPipe(h, None).is_ok() }
            || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
        if !connected {
            break;
        }
        let mut data: Vec<u8> = Vec::new();
        let mut buf = [0u8; 1024];
        loop {
            let mut n = 0u32;
            match unsafe { ReadFile(h, Some(&mut buf), Some(&mut n), None) } {
                Ok(_) if n > 0 => {
                    data.extend_from_slice(&buf[..n as usize]);
                    if data.len() > (1 << 20) {
                        break;
                    }
                }
                _ => break,
            }
        }
        unsafe {
            let _ = DisconnectNamedPipe(h);
        }
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&data) {
            if let Some(arr) = v.get("paths").and_then(|p| p.as_array()) {
                let paths: Vec<String> =
                    arr.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                let _ = proxy.send_event(UserEvent::OpenPaths(paths));
            }
        }
        }
    });
    true
}
