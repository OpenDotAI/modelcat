use std::io;

use super::DETACH_BYTE;

/// Chunked raw-stdin parser that detects `Ctrl+]` (`0x1d`) detach and preserves
/// multibyte UTF-8 sequences (such as CJK characters) split across reads.
#[derive(Debug, PartialEq, Eq)]
pub enum StdinChunk {
    Text(String),
    RawBytes(Vec<u8>),
    Detach,
}

#[derive(Default)]
pub struct StdinChunker {
    pending: Vec<u8>,
}

impl StdinChunker {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<StdinChunk> {
        let mut out = Vec::new();
        if let Some(detach_pos) = bytes.iter().position(|&b| b == DETACH_BYTE) {
            self.drain_bytes(&bytes[..detach_pos], &mut out);
            if !self.pending.is_empty() {
                out.push(StdinChunk::RawBytes(std::mem::take(&mut self.pending)));
            }
            out.push(StdinChunk::Detach);
            return out;
        }
        self.drain_bytes(bytes, &mut out);
        out
    }

    pub fn flush(&mut self) -> Vec<StdinChunk> {
        let mut out = Vec::new();
        if !self.pending.is_empty() {
            match std::str::from_utf8(&self.pending) {
                Ok(valid) if !valid.is_empty() => out.push(StdinChunk::Text(valid.to_owned())),
                _ => out.push(StdinChunk::RawBytes(std::mem::take(&mut self.pending))),
            }
            self.pending.clear();
        }
        out
    }

    fn drain_bytes(&mut self, bytes: &[u8], out: &mut Vec<StdinChunk>) {
        if bytes.is_empty() && self.pending.is_empty() {
            return;
        }
        self.pending.extend_from_slice(bytes);
        loop {
            if self.pending.is_empty() {
                break;
            }
            match std::str::from_utf8(&self.pending) {
                Ok(valid) => {
                    if !valid.is_empty() {
                        out.push(StdinChunk::Text(valid.to_owned()));
                    }
                    self.pending.clear();
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        let valid_bytes: Vec<u8> = self.pending.drain(..valid_up_to).collect();
                        if let Ok(valid_str) = String::from_utf8(valid_bytes) {
                            out.push(StdinChunk::Text(valid_str));
                        }
                    }
                    match err.error_len() {
                        None => {
                            // Incomplete trailing multibyte UTF-8 sequence: wait for next read.
                            break;
                        }
                        Some(invalid_len) => {
                            let bad: Vec<u8> = self.pending.drain(..invalid_len).collect();
                            out.push(StdinChunk::RawBytes(bad));
                        }
                    }
                }
            }
        }
    }
}

#[cfg(unix)]
pub(super) struct RawModeGuard {
    fd: libc::c_int,
    original: libc::termios,
    active: bool,
}

#[cfg(unix)]
impl RawModeGuard {
    pub(super) fn enter() -> io::Result<Option<Self>> {
        let fd = libc::STDIN_FILENO;
        let is_tty = unsafe { libc::isatty(fd) };
        if is_tty == 0 {
            return Ok(None);
        }
        let mut original: libc::termios = unsafe { std::mem::zeroed() };
        if unsafe { libc::tcgetattr(fd, &mut original) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let mut raw = original;
        unsafe { libc::cfmakeraw(&mut raw) };
        if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &raw) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Some(Self {
            fd,
            original,
            active: true,
        }))
    }

    pub(super) fn restore(&mut self) {
        if self.active {
            unsafe {
                let _ = libc::tcsetattr(self.fd, libc::TCSANOW, &self.original);
            }
            self.active = false;
        }
    }
}

#[cfg(unix)]
impl Drop for RawModeGuard {
    fn drop(&mut self) {
        self.restore();
    }
}

#[cfg(not(unix))]
pub(super) struct RawModeGuard;

#[cfg(not(unix))]
impl RawModeGuard {
    pub(super) fn enter() -> io::Result<Option<Self>> {
        Ok(None)
    }
    pub(super) fn restore(&mut self) {}
}

#[cfg(unix)]
pub(super) fn current_tty_size() -> Option<(u16, u16)> {
    for fd in [libc::STDOUT_FILENO, libc::STDIN_FILENO] {
        let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
        let rc = unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut ws) };
        if rc == 0 && ws.ws_col > 0 && ws.ws_row > 0 {
            return Some((ws.ws_col, ws.ws_row));
        }
    }
    None
}

#[cfg(not(unix))]
pub(super) fn current_tty_size() -> Option<(u16, u16)> {
    None
}

pub(super) enum StdinMessage {
    Chunk(StdinChunk),
    Eof,
}

#[cfg(unix)]
pub(super) struct StdinReaderHandle {
    wake_write_fd: libc::c_int,
    join: Option<std::thread::JoinHandle<()>>,
}

#[cfg(unix)]
impl StdinReaderHandle {
    pub(super) fn spawn() -> io::Result<(Self, tokio::sync::mpsc::UnboundedReceiver<StdinMessage>)>
    {
        let mut fds = [0 as libc::c_int; 2];
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let wake_read_fd = fds[0];
        let wake_write_fd = fds[1];
        for fd in [wake_read_fd, wake_write_fd] {
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
            if flags >= 0 {
                let _ = unsafe { libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) };
            }
        }
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();

        let join = match std::thread::Builder::new()
            .name("modelcat-term-stdin".into())
            .spawn(move || {
                let mut chunker = StdinChunker::default();
                let mut buf = [0u8; 4096];
                loop {
                    let mut poll_fds = [
                        libc::pollfd {
                            fd: libc::STDIN_FILENO,
                            events: libc::POLLIN,
                            revents: 0,
                        },
                        libc::pollfd {
                            fd: wake_read_fd,
                            events: libc::POLLIN,
                            revents: 0,
                        },
                    ];
                    let rc = unsafe { libc::poll(poll_fds.as_mut_ptr(), 2, -1) };
                    if rc < 0 {
                        let err = io::Error::last_os_error();
                        if err.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        break;
                    }
                    // Stop signal received via self-pipe.
                    if poll_fds[1].revents != 0 {
                        break;
                    }
                    if (poll_fds[0].revents & (libc::POLLIN | libc::POLLHUP)) != 0 {
                        let n = unsafe {
                            libc::read(
                                libc::STDIN_FILENO,
                                buf.as_mut_ptr().cast::<libc::c_void>(),
                                buf.len(),
                            )
                        };
                        if n < 0 {
                            let err = io::Error::last_os_error();
                            if err.kind() == io::ErrorKind::Interrupted {
                                continue;
                            }
                            break;
                        }
                        if n == 0 {
                            for chunk in chunker.flush() {
                                let _ = tx.send(StdinMessage::Chunk(chunk));
                            }
                            let _ = tx.send(StdinMessage::Eof);
                            break;
                        }
                        let mut detached = false;
                        for chunk in chunker.push(&buf[..n as usize]) {
                            let is_detach = matches!(chunk, StdinChunk::Detach);
                            if tx.send(StdinMessage::Chunk(chunk)).is_err() {
                                detached = true;
                                break;
                            }
                            if is_detach {
                                detached = true;
                                break;
                            }
                        }
                        if detached {
                            break;
                        }
                    } else if (poll_fds[0].revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
                        let _ = tx.send(StdinMessage::Eof);
                        break;
                    }
                }
                unsafe {
                    let _ = libc::close(wake_read_fd);
                }
            }) {
            Ok(handle) => handle,
            Err(err) => {
                unsafe {
                    let _ = libc::close(wake_read_fd);
                    let _ = libc::close(wake_write_fd);
                }
                return Err(err);
            }
        };

        Ok((
            Self {
                wake_write_fd,
                join: Some(join),
            },
            rx,
        ))
    }

    pub(super) fn stop(mut self) {
        self.shutdown_inner();
    }

    fn shutdown_inner(&mut self) {
        if self.wake_write_fd >= 0 {
            let byte: [u8; 1] = [1];
            unsafe {
                let _ = libc::write(
                    self.wake_write_fd,
                    byte.as_ptr().cast::<libc::c_void>(),
                    1,
                );
                let _ = libc::close(self.wake_write_fd);
            }
            self.wake_write_fd = -1;
        }
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(unix)]
impl Drop for StdinReaderHandle {
    fn drop(&mut self) {
        self.shutdown_inner();
    }
}

#[cfg(not(unix))]
pub(super) struct StdinReaderHandle;

#[cfg(not(unix))]
impl StdinReaderHandle {
    pub(super) fn spawn() -> io::Result<(Self, tokio::sync::mpsc::UnboundedReceiver<StdinMessage>)>
    {
        use std::io::Read;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        std::thread::spawn(move || {
            let mut stdin = io::stdin();
            let mut chunker = StdinChunker::default();
            let mut buf = [0u8; 4096];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) => {
                        for chunk in chunker.flush() {
                            let _ = tx.send(StdinMessage::Chunk(chunk));
                        }
                        let _ = tx.send(StdinMessage::Eof);
                        break;
                    }
                    Ok(n) => {
                        for chunk in chunker.push(&buf[..n]) {
                            let stop = matches!(chunk, StdinChunk::Detach);
                            if tx.send(StdinMessage::Chunk(chunk)).is_err() || stop {
                                return;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        Ok((Self, rx))
    }

    pub(super) fn stop(self) {}
}
