fn main() {
    #[cfg(feature = "desktop")]
    {
        println!("cargo:rerun-if-changed=icons/icon.png");
        println!("cargo:rerun-if-changed=icons/ModelCat.icns");
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
            println!("cargo:rerun-if-changed=src/quit_shortcut.m");
            cc::Build::new()
                .file("src/quit_shortcut.m")
                .flag("-fobjc-arc")
                .compile("quit_shortcut");

            let metal_files = [
                "src/native_terminal/macos/metal_terminal_bridge.h",
                "src/native_terminal/macos/glyph_atlas.h",
                "src/native_terminal/macos/glyph_atlas.m",
                "src/native_terminal/macos/metal_renderer.h",
                "src/native_terminal/macos/metal_renderer.m",
                "src/native_terminal/macos/paste_peek_view.h",
                "src/native_terminal/macos/paste_peek_view.m",
                "src/native_terminal/macos/metal_terminal_view.m",
            ];
            for path in &metal_files {
                println!("cargo:rerun-if-changed={path}");
            }

            cc::Build::new()
                .include("src/native_terminal/macos")
                .file("src/native_terminal/macos/glyph_atlas.m")
                .file("src/native_terminal/macos/metal_renderer.m")
                .file("src/native_terminal/macos/paste_peek_view.m")
                .file("src/native_terminal/macos/metal_terminal_view.m")
                .flag("-fobjc-arc")
                .flag("-Wno-deprecated-declarations")
                .compile("modelcat_metal_terminal");

            for framework in [
                "AppKit",
                "Foundation",
                "Metal",
                "QuartzCore",
                "CoreText",
                "CoreGraphics",
                "UniformTypeIdentifiers",
            ] {
                println!("cargo:rustc-link-lib=framework={framework}");
            }
        }
        tauri_build::build();
    }
}
