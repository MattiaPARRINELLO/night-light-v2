//! Lanceur natif : démarre le serveur embarqué, ouvre la fenêtre kiosque,
//! puis ferme le serveur quand la fenêtre se ferme ou sur Ctrl+C / SIGTERM.
//!
//! Le navigateur tourne avec un profil dédié et unique à chaque lancement
//! (`--user-data-dir`), sinon Chrome délègue à une instance déjà ouverte, rend
//! la main aussitôt et le lanceur croirait la fenêtre fermée. À la sortie, le
//! navigateur lancé ici est arrêté avec le serveur, et son profil supprimé.

use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const HEALTH_INTERVAL: Duration = Duration::from_millis(300);
/// Délai laissé au navigateur pour ouvrir sa fenêtre avant de le considérer
/// comme fermé : Chrome peut sortir immédiatement s'il n'arrive pas à démarrer.
const BROWSER_GRACE: Duration = Duration::from_millis(1200);
const POLL_INTERVAL: Duration = Duration::from_millis(250);

/// Emplacements standard de Chrome et Edge sous Windows : `PATH` ne les contient
/// pas toujours, et le show comme le tableau de bord doivent les essayer pareil.
/// La liste reste compilée partout : elle est sans effet hors Windows, et un
/// test unitaire la vérifie sans machine Windows.
const WINDOWS_CHROME_PATHS: [&str; 4] = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
];

/// Délai laissé au serveur pour sortir proprement avant un SIGKILL.
const STOP_TIMEOUT: Duration = Duration::from_secs(10);

static INTERRUPTED: AtomicBool = AtomicBool::new(false);

fn interrompu() -> bool {
    INTERRUPTED.load(Ordering::SeqCst)
}

/// Garde du serveur : l'arrêter est la seule façon de ne pas laisser un
/// processus orphelin quand le lanceur s'en va, y compris sur signal.
struct SidecarGuard {
    child: Child,
}

impl Drop for SidecarGuard {
    fn drop(&mut self) {
        stop_gracefully(&mut self.child, STOP_TIMEOUT);
    }
}

/// Arrête le serveur en douceur : SIGTERM lui laisse le temps de rendre la main
/// (verrou d'instance libéré, sessions purgées), puis SIGKILL en dernier
/// recours. Sous Windows, `Child::kill` termine le processus directement.
fn stop_gracefully(child: &mut Child, timeout: Duration) {
    #[cfg(not(unix))]
    let _ = timeout;
    #[cfg(unix)]
    {
        // `kill` échoue si le processus est déjà parti : sans conséquence.
        unsafe {
            libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Garde d'une fenêtre : le navigateur lancé ici meurt avec le lanceur, et le
/// profil jetable est supprimé pour que le lancement suivant reparte propre.
struct WindowGuard {
    child: Option<Child>,
    /// Renseigné uniquement quand ce processus a créé le dossier : il ne
    /// supprime jamais un chemin qu'il n'a pas créé lui-même.
    profile: Option<PathBuf>,
}

impl WindowGuard {
    /// Vrai quand la fenêtre suivie s'est fermée (ou n'est plus suivable).
    fn closed(&mut self) -> bool {
        let Some(child) = self.child.as_mut() else {
            return false;
        };
        match child.try_wait() {
            Ok(Some(_)) => true,
            Ok(None) => false,
            // Fenêtre non suivable : on continue, l'arrêt restera manuel.
            Err(_) => {
                self.child = None;
                false
            }
        }
    }
}

impl Drop for WindowGuard {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        // Au mieux : Chrome peut encore tenir des fichiers, on ne bloque pas.
        if let Some(profile) = self.profile.as_ref() {
            let _ = fs::remove_dir_all(profile);
        }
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

/// Attend le health, en abandonnant tout de suite si un signal arrive : sinon
/// un Ctrl+C pendant le démarrage laisserait tourner le serveur jusqu'au délai.
fn wait_for_health(port: u16) -> bool {
    let deadline = Instant::now() + HEALTH_TIMEOUT;
    while Instant::now() < deadline {
        if interrompu() {
            return false;
        }
        if check_health(port) {
            return true;
        }
        thread::sleep(HEALTH_INTERVAL);
    }
    false
}

/// Installe le gestionnaire Ctrl+C / SIGTERM / SIGHUP : sans lui, un `kill`
/// termine le lanceur sans exécuter le `Drop` du garde, et le serveur survit en
/// orphelin.
fn install_signal_handler() {
    if let Err(error) = ctrlc::set_handler(|| {
        INTERRUPTED.store(true, Ordering::SeqCst);
    }) {
        eprintln!("Signal non intercepté : {}", error);
    }
}

/// Crée un profil navigateur jetable, unique à ce lancement.
///
/// Le dossier est créé ici, en 0700, avec un nom qui porte le PID et les
/// nanosecondes : c'est cette création qui prouve qu'on en est propriétaire, et
/// non le simple fait que le chemin existe. Un échec rend `None` : le lanceur
/// ouvre alors le navigateur sans profil dédié, plutôt que de supprimer un
/// chemin qui ne lui appartient pas.
fn create_browser_profile() -> Option<PathBuf> {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_nanos();
    let dir = env::temp_dir().join(format!("nightlight-browser-{}-{}", std::process::id(), nanos));
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&dir).ok()?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir(&dir).ok()?;
    }
    Some(dir)
}

/// Lance un navigateur Chromium (chemin ou nom) en kiosque, profil dédié.
#[cfg(not(target_os = "macos"))]
fn spawn_chromium<P: AsRef<std::ffi::OsStr>>(
    program: P,
    url: &str,
    profile: Option<&Path>,
    kiosk: bool,
) -> Option<Child> {
    let mut command = Command::new(program);
    if kiosk {
        command.arg("--kiosk");
    }
    command.arg(format!("--app={}", url));
    if let Some(profile) = profile {
        command.arg(format!("--user-data-dir={}", profile.display()));
    }
    command.spawn().ok()
}

#[cfg(target_os = "linux")]
fn firefox(url: &str) -> Option<Child> {
    Command::new("firefox").args(["--kiosk", url]).spawn().ok()
}

/// Un navigateur qui échoue dans les premières millisecondes n'a pas ouvert de
/// fenêtre : on l'ignore et on essaie le suivant. Un code de sortie 0 signifie
/// au contraire une fenêtre ouverte puis refermée aussitôt, et le lanceur doit
/// alors s'arrêter, pas tenter un autre navigateur.
#[cfg(not(target_os = "macos"))]
fn opened(child: Option<Child>) -> Option<Child> {
    let mut child = child?;
    thread::sleep(BROWSER_GRACE);
    match child.try_wait() {
        Ok(Some(status)) if !status.success() => None,
        _ => Some(child),
    }
}

#[cfg(not(target_os = "macos"))]
fn open_browser(url: &str, profile: Option<&Path>) -> Option<Child> {
    #[cfg(target_os = "windows")]
    {
        // Chercher Chrome/Edge dans les emplacements standards
        for path in &WINDOWS_CHROME_PATHS {
            if Path::new(path).exists() {
                if let Some(child) = opened(spawn_chromium(path, url, profile, true)) {
                    return Some(child);
                }
            }
        }
        for browser in &["chrome", "msedge"] {
            if let Some(child) = opened(spawn_chromium(browser, url, profile, true)) {
                return Some(child);
            }
        }
        let _ = Command::new("cmd").args(["/C", "start", url]).spawn();
        None
    }
    #[cfg(target_os = "linux")]
    {
        for browser in &["google-chrome", "chromium", "chromium-browser"] {
            if let Some(child) = opened(spawn_chromium(browser, url, profile, true)) {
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

/// Ouvre le tableau de bord dans sa propre fenêtre et son propre profil.
///
/// Le tableau de bord pilote le show : sans lui, une fenêtre kiosque n'offre
/// aucun moyen de revenir aux réglages. Il a un profil distinct, donc un
/// processus distinct : la fermeture du show arrête tout, la fermeture du
/// tableau de bord laisse le show tourner, et l'état kiosque d'une fenêtre ne
/// contamine jamais l'autre.
#[cfg(not(target_os = "macos"))]
fn open_dashboard(url: &str, profile: Option<&Path>) -> Option<Child> {
    let dashboard = format!("{}/dashboard", url.trim_end_matches('/'));
    #[cfg(target_os = "windows")]
    {
        // Mêmes emplacements que pour le show : un Chrome installé hors du PATH
        // doit aussi pouvoir ouvrir le tableau de bord.
        for path in &WINDOWS_CHROME_PATHS {
            if Path::new(path).exists() {
                if let Some(child) = opened(spawn_chromium(path, &dashboard, profile, false)) {
                    return Some(child);
                }
            }
        }
        for browser in &["chrome", "msedge"] {
            if let Some(child) = opened(spawn_chromium(browser, &dashboard, profile, false)) {
                return Some(child);
            }
        }
        let _ = Command::new("cmd").args(["/C", "start", &dashboard]).spawn();
        None
    }
    #[cfg(target_os = "linux")]
    {
        for browser in &["google-chrome", "chromium", "chromium-browser"] {
            if let Some(child) = opened(spawn_chromium(browser, &dashboard, profile, false)) {
                return Some(child);
            }
        }
        let _ = Command::new("xdg-open").arg(&dashboard).spawn();
        None
    }
}

/// macOS : l'application est lancée par Launch Services, donc son processus
/// n'est pas un enfant direct et la fermeture n'est pas détectable.
#[cfg(target_os = "macos")]
fn open_browser(url: &str, _profile: Option<&Path>) -> Option<Child> {
    let _ = Command::new("open").arg(url).spawn();
    None
}

#[cfg(target_os = "macos")]
fn open_dashboard(url: &str, _profile: Option<&Path>) -> Option<Child> {
    let dashboard = format!("{}/dashboard", url.trim_end_matches('/'));
    let _ = Command::new("open").arg(dashboard).spawn();
    None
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
        if interrompu() {
            eprintln!("Arrêt demandé pendant le démarrage.");
            return;
        }
        eprintln!("Le serveur n'a pas répondu dans le délai imparti.");
        // Arrêter le sidecar avant de sortir en erreur : `exit` ne passe pas
        // par le `Drop`, et le serveur resterait orphelin.
        drop(guard);
        std::process::exit(1);
    }

    // Le health peut réussir juste après l'arrivée du signal : on revérifie
    // avant d'ouvrir une fenêtre, sinon un Ctrl+C pendant le démarrage
    // laisserait le navigateur et le serveur tourner.
    if interrompu() {
        eprintln!("Arrêt demandé pendant le démarrage.");
        return;
    }

    let url = format!("http://127.0.0.1:{}", port);
    let show_profile = create_browser_profile();
    let mut browser = WindowGuard {
        child: open_browser(&url, show_profile.as_deref()),
        profile: show_profile,
    };
    if browser.child.is_none() {
        eprintln!(
            "Fenêtre non suivable : ferme Night Light avec Ctrl+C, ou ouvre {} à la main.",
            url
        );
    }

    // Tableau de bord séparé : profil distinct pour ne pas hériter du kiosque,
    // processus distinct pour que sa fermeture ne touche pas au show.
    let dashboard_profile = create_browser_profile();
    let _dashboard = WindowGuard {
        child: open_dashboard(&url, dashboard_profile.as_deref()),
        profile: dashboard_profile,
    };

    while !interrompu() && !browser.closed() && !matches!(guard.child.try_wait(), Ok(Some(_))) {
        thread::sleep(POLL_INTERVAL);
    }

    // Les gardes tombent ici, dans l'ordre inverse : la fenêtre puis le
    // serveur, arrêté proprement pour libérer son verrou d'instance.
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Garde-fou : le tableau de bord et le show cherchent Chrome et Edge aux
    /// mêmes endroits. Une liste vidée ou réduite à un navigateur casserait
    /// silencieusement l'un des deux sous Windows, invisible depuis Linux.
    #[test]
    fn les_chemins_windows_couvrent_chrome_et_edge() {
        let chrome = WINDOWS_CHROME_PATHS
            .iter()
            .filter(|chemin| chemin.ends_with("chrome.exe"))
            .count();
        let edge = WINDOWS_CHROME_PATHS
            .iter()
            .filter(|chemin| chemin.ends_with("msedge.exe"))
            .count();
        assert_eq!(chrome, 2, "deux emplacements Chrome attendus");
        assert_eq!(edge, 2, "deux emplacements Edge attendus");
        assert!(WINDOWS_CHROME_PATHS
            .iter()
            .all(|chemin| chemin.starts_with("C:\\")));
    }
}
