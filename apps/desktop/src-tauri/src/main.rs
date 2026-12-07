#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Desktop host wiring. Each feature lives in its own module with `setup` (and `stop` when it owns a process);
// a new feature adds its module here, its commands to the handler list, and its UI under src/features/.
mod battery;
mod desktop;
mod look;
mod notion;
mod pet;
mod runtime;
mod shelf;
mod sidecar;
mod taskbar;

use tauri::Manager;

fn main() {
    let context = tauri::generate_context!();
    let startup_name = context.config().identifier.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| pet::show_main(app)))
        .plugin(tauri_plugin_autostart::Builder::new().app_name(startup_name).build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol(look::SCHEME, look::serve)
        .setup(|app| {
            let automatic = std::fs::read(app.path().app_local_data_dir()?.join("desktop-settings.json")).ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                .and_then(|v| v["automatic_checks"].as_bool()).unwrap_or(true);
            app.manage(desktop::DesktopState::new(automatic));
            notion::setup(app.handle()).map_err(std::io::Error::other)?;
            // Optional features degrade on their own: a missing helper shows in its UI, the app still starts.
            shelf::setup(app.handle());
            battery::setup(app.handle());
            taskbar::setup(app.handle())?;
            look::setup(app.handle());
            pet::create_tray(app.handle())?;
            pet::create_pet_window(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            notion::backend_snapshot, notion::verify_workspace, notion::connect_workspace, notion::reauthorize_workspace,
            notion::page_route_request, notion::client_request, notion::oauth_request, notion::open_notion_authorization,
            notion::content_request,
            desktop::desktop_settings, desktop::set_autostart, desktop::set_update_checks, desktop::check_app_update,
            desktop::install_app_update,
            battery::battery_snapshot, battery::battery_refresh,
            shelf::shelf_status, shelf::shelf_request,
            pet::show_console, pet::quit_app, pet::pet_expand, pet::pet_open, look::pet_look,
            taskbar::taskbar_fit, taskbar::taskbar_theme,
        ])
        .on_window_event(|window, event| match event {
            // The console only hides: the app lives on in the pet and the tray until Quit.
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => { api.prevent_close(); let _ = window.hide(); }
            tauri::WindowEvent::Moved(position) if window.label() == pet::PET => pet::remember_position(window, *position),
            _ => {}
        })
        .build(context)
        .expect("DeskPet LV999 could not start")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                shelf::stop(app);
                notion::stop(app);
            }
        });
}
