use std::env;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_INTERVAL: Duration = Duration::from_millis(300);

struct SidecarGuard {
    child: std::process::Child,
}

impl Drop for SidecarGuard {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn find_free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("impossible de trouver un port libre");
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    port
}

fn sidecar_path() -> PathBuf {
    let exe = env::current_exe().expect("impossible de déterminer le chemin de l'exécutable");
    let dir = exe.parent().expect("pas de répertoire parent");
    #[cfg(target_os = "windows")]
    {
        dir.join("nightlight-server.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        dir.join("nightlight-server")
    }
}

fn check_health(port: u16) -> bool {
    if let Ok(mut stream) = TcpStream::connect(format!("127.0.0.1:{}", port)) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let request = format!(
            "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            port
        );
        if stream.write_all(request.as_bytes()).is_ok() {
            let mut buf = String::new();
            let _ = stream.read_to_string(&mut buf);
            // Vérifier le status code et le body
            if buf.starts_with("HTTP/1.1 200") || buf.starts_with("HTTP/1.0 200") {
                return buf.contains("\"ok\"") && buf.contains("true");
            }
        }
    }
    false
}

fn wait_for_health(port: u16) -> bool {
    let deadline = Instant::now() + HEALTH_TIMEOUT;
    while Instant::now() < deadline {
        if check_health(port) {
            return true;
        }
        thread::sleep(HEALTH_INTERVAL);
    }
    false
}

fn open_browser(url: &str) {
    #[cfg(target_os = "windows")]
    {
        // Chercher Chrome/Edge dans les emplacements standards
        let paths = [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ];
        for p in &paths {
            if std::path::Path::new(p).exists() {
                if Command::new(p)
                    .args(["--kiosk", &format!("--app={}", url)])
                    .spawn()
                    .is_ok()
                {
                    return;
                }
            }
        }
        // Fallback PATH
        for browser in &["chrome", "msedge"] {
            if Command::new(browser)
                .args(["--kiosk", &format!("--app={}", url)])
                .spawn()
                .is_ok()
            {
                return;
            }
        }
        let _ = Command::new("cmd").args(["/C", "start", url]).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        for browser in &["google-chrome", "chromium", "chromium-browser", "firefox"] {
            if Command::new(browser)
                .args(["--kiosk", &format!("--app={}", url)])
                .spawn()
                .is_ok()
            {
                return;
            }
        }
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

fn main() {
    let port = find_free_port();
    let sidecar = sidecar_path();

    if !sidecar.exists() {
        eprintln!("Serveur introuvable : {}", sidecar.display());
        std::process::exit(1);
    }

    let child = match Command::new(&sidecar)
        .args([
            "--no-open",
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
        ])
        .env(
            "PATH",
            format!(
                "{}{}{}",
                sidecar
                    .parent()
                    .unwrap_or(std::path::Path::new("."))
                    .display(),
                if cfg!(target_os = "windows") {
                    ";"
                } else {
                    ":"
                },
                env::var("PATH").unwrap_or_default()
            ),
        )
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Impossible de lancer le serveur : {}", e);
            std::process::exit(1);
        }
    };

    let mut guard = SidecarGuard { child };

    if !wait_for_health(port) {
        eprintln!("Le serveur n'a pas répondu dans le délai imparti.");
        std::process::exit(1);
    }

    let url = format!("http://127.0.0.1:{}", port);
    open_browser(&url);

    // Attendre la fin du serveur (ou Ctrl+C via le signal handler par défaut)
    let _ = guard.child.wait();
    // guard dropped here → kills sidecar
}
