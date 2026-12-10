mod highlight;
use std::{
    env,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    thread,
    time::{Duration, Instant},
};
const LIMIT: usize = 8 * 1024 * 1024;

fn serve(mut stream: TcpStream, token: &str) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    let mut data = Vec::new();
    let mut chunk = [0u8; 8192];
    let header_end = loop {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        data.extend_from_slice(&chunk[..n]);
        if let Some(pos) = data.windows(4).position(|x| x == b"\r\n\r\n") {
            break pos + 4;
        }
        if data.len() > 16384 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    };
    let header =
        std::str::from_utf8(&data[..header_end]).map_err(|_| io::ErrorKind::InvalidData)?;
    if header.lines().next() != Some(&format!("POST /{token} HTTP/1.1")) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let len = header
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.trim().parse::<usize>().ok())
        .filter(|len| *len <= LIMIT)
        .ok_or(io::ErrorKind::InvalidData)?;
    while data.len() < header_end + len {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        data.extend_from_slice(&chunk[..n]);
    }
    let (language, text): (String, String) =
        serde_json::from_slice(&data[header_end..header_end + len])
            .map_err(|_| io::ErrorKind::InvalidData)?;
    if text.len() > 1024 * 1024 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let output = serde_json::to_vec(&highlight::highlight(&language, &text))?;
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        output.len()
    )?;
    stream.write_all(&output)
}
fn main() -> io::Result<()> {
    let args: Vec<String> = env::args().collect();
    if args.get(1).map(String::as_str) == Some("--stdio") {
        let mut data = String::new();
        io::stdin()
            .take(LIMIT as u64 + 1)
            .read_to_string(&mut data)?;
        if data.len() > LIMIT {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let (language, text): (String, String) = serde_json::from_str(&data)?;
        if text.len() > 1024 * 1024 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        serde_json::to_writer(io::stdout(), &highlight::highlight(&language, &text))?;
        return Ok(());
    }
    let port: u16 = args
        .get(1)
        .and_then(|x| x.parse().ok())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let token = args
        .get(2)
        .filter(|x| x.len() == 32 && x.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or(io::ErrorKind::InvalidInput)?;
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    listener.set_nonblocking(true)?;
    println!("ready");
    io::stdout().flush()?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(4) {
        match listener.accept() {
            Ok((stream, _)) => return serve(stream, token),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20))
            }
            Err(e) => return Err(e),
        }
    }
    Err(io::ErrorKind::TimedOut.into())
}
