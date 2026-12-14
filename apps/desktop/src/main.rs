#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    error::Error,
    fs::{DirBuilder, OpenOptions},
    io::{BufRead, BufReader},
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

#[derive(Default)]
struct Backend(Mutex<Option<Child>>);

impl Backend {
    fn stop(&self) {
        let Some(mut child) = self.0.lock().expect("backend lock").take() else {
            return;
        };

        // 关闭管道后运行时会停止工作机，外壳意外退出也能收到 EOF。
        drop(child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(13);
        while Instant::now() < deadline {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn window_url(app: &AppHandle) -> &Url {
    let WebviewUrl::External(url) = &app.config().app.windows[0].url else {
        unreachable!("the personal desktop window uses the local API origin");
    };
    url
}

fn show_error(app: &AppHandle, message: &str) {
    let exit = app.clone();
    app.dialog()
        .message(message)
        .title("ComfyShop")
        .kind(MessageDialogKind::Error)
        .show(move |_| exit.exit(1));
}

fn start_backend(app: &AppHandle, data_dir: &Path) -> Result<(), Box<dyn Error>> {
    let resources = app.path().resource_dir()?.join("runtime");
    let logs = data_dir.join("logs");
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder.recursive(true).create(&logs)?;
    let log_path = logs.join("api.log");
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    let log = options.create(true).append(true).open(&log_path)?;
    let port = window_url(app).port().expect("the desktop URL has a port");

    let python = if cfg!(windows) {
        "python/python.exe"
    } else {
        "python/bin/python3"
    };
    let mut command = Command::new(resources.join(python));
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("COMFYSHOP_")
        {
            command.env_remove(key);
        }
    }
    let mut child = command
        .args(["-I", "-B", "-u"])
        .arg(resources.join("desktop_runtime.py"))
        .arg(&resources)
        .arg(data_dir)
        .arg(port.to_string())
        .current_dir(data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log)
        .spawn()?;
    let output = child.stdout.take().expect("backend stdout is piped");
    *app.state::<Backend>().0.lock().expect("backend lock") = Some(child);

    let app = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Some(path) = line.strip_prefix("comfyshop-ready ") else {
                continue;
            };
            let Ok(url) = Url::parse(path) else { continue };
            if url.scheme() != "http"
                || url.host_str() != Some("127.0.0.1")
                || !url.path().starts_with("/_launch/")
                || url.port().is_none()
            {
                continue;
            }
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let mut config = handle.config().app.windows[0].clone();
                let origin = url.origin();
                config.url = WebviewUrl::External(url);
                if WebviewWindowBuilder::from_config(&handle, &config)
                    .and_then(|builder| {
                        builder
                            .on_navigation(move |next| next.origin() == origin)
                            .build()
                    })
                    .is_err()
                {
                    show_error(&handle, "无法打开 ComfyShop 窗口。");
                }
            });
        }
        if app
            .state::<Backend>()
            .0
            .lock()
            .expect("backend lock")
            .is_some()
        {
            show_error(
                &app,
                &format!("本机服务已停止。日志位置\n{}", log_path.display()),
            );
        }
    });
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Backend::default())
        .setup(|app| {
            let data_dir = std::env::var_os("COMFYSHOP_PERSONAL_DATA_DIR")
                .map(std::path::PathBuf::from)
                .map(Ok)
                .unwrap_or_else(|| app.path().app_local_data_dir())?;
            if let Err(error) = start_backend(app.handle(), &data_dir) {
                show_error(app.handle(), &format!("无法启动 ComfyShop。\n{error}"));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("build ComfyShop");
    app.run(|handle, event| match event {
        RunEvent::WindowEvent {
            event: tauri::WindowEvent::Destroyed,
            ..
        } => handle.exit(0),
        RunEvent::Exit => handle.state::<Backend>().stop(),
        _ => {}
    });
}
