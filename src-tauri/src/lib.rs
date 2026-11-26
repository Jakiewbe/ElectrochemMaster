mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::write_export_chunk,
            commands::write_file_bytes_to_path_cmd,
            commands::begin_atomic_file_write_cmd,
            commands::append_atomic_file_chunk_cmd,
            commands::finish_atomic_file_write_cmd,
            commands::abort_atomic_file_write_cmd,
            commands::classify_paths_cmd,
            commands::read_file_bytes_cmd,
            commands::read_file_binary_cmd,
            commands::parse_file,
            commands::parse_eis_bytes_cmd,
            commands::parse_folder,
            commands::inspect_spectrum_data,
            commands::run_lin_kk_cmd,
            commands::fit_spectrum_data,
            commands::fit_batch_spectra_cmd,
            commands::fit_batch_with_specs_cmd,
            commands::export_eis_data_cmd,
            commands::preflight_origin_export_cmd,
            commands::export_eis_origin_opju_cmd,
            commands::export_pulse_origin_opju_cmd,
            commands::compute_native_drt_cmd,
            commands::export_native_drt_cmd,
            commands::run_matlab_drt,
            commands::export_workbook_from_drt_dir,
            commands::get_dev_resource_paths,
            commands::load_cc_folder_cmd,
            commands::load_cc_paths_cmd,
            commands::load_cc_payloads_cmd,
            commands::export_cc_curves_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run ElectrochemMaster scientific workbench");
}
