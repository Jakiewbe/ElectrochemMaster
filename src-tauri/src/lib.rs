mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::io::write_export_chunk,
            commands::io::write_file_bytes_to_path_cmd,
            commands::io::begin_atomic_file_write_cmd,
            commands::io::append_atomic_file_chunk_cmd,
            commands::io::finish_atomic_file_write_cmd,
            commands::io::abort_atomic_file_write_cmd,
            commands::classify::classify_paths_cmd,
            commands::io::read_file_bytes_cmd,
            commands::io::read_file_binary_cmd,
            commands::eis::parse_file,
            commands::eis::parse_eis_bytes_cmd,
            commands::eis::parse_folder,
            commands::eis::inspect_spectrum_data,
            commands::eis::run_lin_kk_cmd,
            commands::eis::fit_spectrum_data,
            commands::eis::fit_batch_spectra_cmd,
            commands::eis::fit_batch_with_specs_cmd,
            commands::eis::export_eis_data_cmd,
            commands::origin::preflight_origin_export_cmd,
            commands::origin::export_eis_origin_opju_cmd,
            commands::origin::export_pulse_origin_opju_cmd,
            commands::origin::export_kinetics_origin_opju_cmd,
            commands::drt::compute_native_drt_cmd,
            commands::drt::export_native_drt_cmd,
            commands::drt::run_matlab_drt,
            commands::drt::export_workbook_from_drt_dir,
            commands::resources::get_dev_resource_paths,
            commands::cc::load_cc_folder_cmd,
            commands::cc::load_cc_paths_cmd,
            commands::cc::load_cc_payloads_cmd,
            commands::cc::export_cc_curves_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run ElectrochemMaster scientific workbench");
}
