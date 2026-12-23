use serde::Serialize;

#[derive(Serialize)]
struct RuntimeInfo {
    platform: &'static str,
    arch: &'static str,
    mobile: bool,
    version: &'static str,
}

#[tauri::command]
fn get_runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        mobile: cfg!(mobile),
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![get_runtime_info])
        .run(tauri::generate_context!())
        .expect("error while running inpace tauri application");
}
