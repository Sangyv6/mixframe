// 桌面入口；安卓入口在 lib.rs 的 mobile_entry_point。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    mixframe_lib::run()
}
