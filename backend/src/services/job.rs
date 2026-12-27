//! One private Job and completion port per Service command, independent of the launcher lifetime.

use std::io::{self, PipeReader};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::null_mut;
use std::time::Duration;
use windows_sys::Win32::Foundation::{INVALID_HANDLE_VALUE, WAIT_TIMEOUT};
use windows_sys::Win32::System::IO::{CreateIoCompletionPort, GetQueuedCompletionStatus};

use crate::windows_owned_runtime::{ChildEnvironment, WindowsOwnedRuntime};

pub(super) struct Job {
    runtime: WindowsOwnedRuntime,
    port: OwnedHandle,
}

impl Job {
    pub(super) fn spawn(
        command: &str,
        cwd: &Path,
        environment: Option<&ChildEnvironment>,
    ) -> io::Result<(Self, PipeReader, PipeReader)> {
        // SAFETY: No file or existing port. Only this Job will post notifications.
        let raw = unsafe { CreateIoCompletionPort(INVALID_HANDLE_VALUE, null_mut(), 0, 1) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: Success returns a new, non-inheritable handle.
        let port = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut runtime = WindowsOwnedRuntime::spawn_cmd(command, cwd, &port, environment)?;
        let stdout = runtime.stdout.take().expect("新建进程的标准输出管道");
        let stderr = runtime.stderr.take().expect("新建进程的标准错误管道");
        Ok((Self { runtime, port }, stdout, stderr))
    }

    pub(super) fn active(&self) -> io::Result<bool> {
        self.runtime.active()
    }

    pub(super) fn wait_root(&self, timeout: Duration) -> io::Result<Option<u32>> {
        self.runtime.wait_root(timeout)
    }

    pub(super) fn terminate(&self, timeout: Duration) -> io::Result<()> {
        self.runtime.release(timeout).map_err(|error| {
            if error.kind() == io::ErrorKind::TimedOut {
                io::Error::new(io::ErrorKind::TimedOut, "未确认 Service 进程树退出")
            } else {
                error
            }
        })
    }

    pub(super) fn wait_empty(&self) -> io::Result<()> {
        // Job messages can be lost. Recheck accounting on each wake and after a bounded wait.
        while self.active()? {
            let mut message = 0;
            let mut key = 0;
            let mut value = null_mut();
            // SAFETY: The port and outputs stay live. The message payload may be a PID, not a pointer.
            let ok = unsafe {
                GetQueuedCompletionStatus(self.port.as_raw_handle(), &mut message, &mut key, &mut value, 1_000)
            };
            if ok == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(WAIT_TIMEOUT as i32) {
                    return Err(error);
                }
            }
        }
        Ok(())
    }
}
