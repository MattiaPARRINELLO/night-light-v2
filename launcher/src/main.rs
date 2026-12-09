//! Lanceur natif : démarre le serveur embarqué, ouvre la fenêtre kiosque,
//! puis ferme le serveur quand la fenêtre se ferme ou sur Ctrl+C / SIGTERM.
//!
//! Le navigateur tourne avec un profil dédié (`--user-data-dir`), sinon Chrome
//! délègue à une instance déjà ouverte, rend la main aussitôt et le lanceur
//! croirait la fenêtre fermée.

use std::env;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_INTERVAL: Duration = Duration::from_millis(300);
/// Délai laissé au navigateur pour ouvrir sa fenêtre avant de le considérer
/// comme fermé : Chrome peut sortir immédiatement s'il n'arrive pas à démarrer.
const BROWSER_GRACE: Duration = Duration::from_millis(1200);
const POLL_INTERVAL: Duration = Duration::from_millis(250);

static INTERRUPTED: AtomicBool = AtomicBool::new(false);

struct SidecarGuard {
    child: Child,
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

/// Installe le gestionnaire Ctrl+C / SIGTERM : sans lui, un `kill` termine le
/// lanceur sans exécuter le `Drop` du garde, et le serveur survit en orphelin.
fn install_signal_handler() {
    if let Err(error) = ctrlc::set_handler(|| {
        INTERRUPTED.store(true, Ordering::SeqCst);
    }) {
        eprintln!("Signal non intercepté : {}", error);
    }
}

/// Profil navigateur dédié, dans le dossier temporaire : il évite la
/// délégation à une instance Chrome déjà lancée et repart propre à chaque
/// installation.
#[cfg(not(target_os = "macos"))]
fn browser_profile_dir() -> PathBuf {
    env::temp_dir().join("nightlight-browser-profile")
}

/// Lance un navigateur Chromium (chemin ou nom) en kiosque, avec profil dédié.
#[cfg(not(target_os = "macos"))]
fn spawn_chromium<P: AsRef<std::ffi::OsStr>>(program: P, url: &str) -> Option<Child> {
    Command::new(program)
        .args([
            "--kiosk",
            &format!("--app={}", url),
            &format!("--user-data-dir={}", browser_profile_dir().display()),
        ])
        .spawn()
        .ok()
}

#[cfg(target_os = "linux")]
fn firefox(url: &str) -> Option<Child> {
    Command::new("firefox").args(["--kiosk", url]).spawn().ok()
}

/// Ouvre l'interface et rend le processus de la fenêtre quand il est suivable.
///
/// Un navigateur qui sort dans les premières millisecondes n'a pas ouvert de
/// fenêtre : on l'ignore et on essaie le suivant, plutôt que de croire à une
/// fermeture immédiate.
#[cfg(not(target_os = "macos"))]
fn opened(child: Option<Child>) -> Option<Child> {
    let mut child = child?;
    thread::sleep(BROWSER_GRACE);
    match child.try_wait() {
        Ok(Some(_)) => None,
        _ => Some(child),
    }
}

fn open_browser(url: &str) -> Option<Child> {
    #[cfg(target_os = "windows")]
    {
        // Chercher Chrome/Edge dans les emplacements standards
        let paths = [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ];
        for path in &paths {
            if Path::new(path).exists() {
                if let Some(child) = opened(spawn_chromium(Path::new(path), url)) {
                    return Some(child);
                }
            }
        }
        for browser in &["chrome", "msedge"] {
            if let Some(child) = opened(spawn_chromium(browser, url)) {
                return Some(child);
            }
        }
        let _ = Command::new("cmd").args(["/C", "start", url]).spawn();
        None
    }
    #[cfg(target_os = "macos")]
    {
        // macOS reste sur `open` : l'application est lancée par Launch Services,
        // donc son processus n'est pas un enfant direct et n'est pas suivable.
        let _ = Command::new("open").arg(url).spawn();
        None
    }
    #[cfg(target_os = "linux")]
    {
        for browser in &["google-chrome", "chromium", "chromium-browser"] {
            if let Some(child) = opened(spawn_chromium(browser, url)) {
                return Some(child);
            }
        }
        if let Some(child) = opened(firefox(url)) {
            return Some(child);
        }
        let _ = Command::new("xdg-open").arg(url).spawn();
        None
    }
}

/// Vrai quand la fenêtre s'est fermée ou que le serveur s'est arrêté.
fn should_stop(browser: &mut Option<Child>, server: &mut Child) -> bool {
    if INTERRUPTED.load(Ordering::SeqCst) {
        return true;
    }
    if let Ok(Some(_)) = server.try_wait() {
        return true;
    }
    let Some(child) = browser.as_mut() else {
        return false;
    };
    match child.try_wait() {
        Ok(Some(_)) => true,
        Ok(None) => false,
        // Fenêtre non suivable : on continue, l'arrêt restera manuel.
        Err(_) => {
            *browser = None;
            false
        }
    }
}

fn main() {
    install_signal_handler();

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
        return;
    }

    let url = format!("http://127.0.0.1:{}", port);
    let mut browser = open_browser(&url);
    if browser.is_none() {
        eprintln!(
            "Fenêtre non suivable : ferme Night Light avec Ctrl+C, ou ouvre {} à la main.",
            url
        );
    }

    while !should_stop(&mut browser, &mut guard.child) {
        thread::sleep(POLL_INTERVAL);
    }

    // Le garde est lâché ici : il arrête le serveur, y compris après un signal.
}
