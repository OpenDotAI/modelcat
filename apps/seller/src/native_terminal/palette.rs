use alacritty_terminal::term::color::Colors as TermColors;
use alacritty_terminal::vte::ansi::{Color, NamedColor, Rgb};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ThemeKind {
    #[default]
    Dark,
    Light,
}

impl ThemeKind {
    pub fn from_str_lossy(value: &str) -> Self {
        if value.trim().eq_ignore_ascii_case("light") {
            Self::Light
        } else {
            Self::Dark
        }
    }

    pub fn is_dark(self) -> bool {
        matches!(self, Self::Dark)
    }
}

/// Packs 8-bit RGBA channels into a single `u32` in big-endian `0xRRGGBBAA` layout.
#[inline]
pub const fn pack_rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
    ((r as u32) << 24) | ((g as u32) << 16) | ((b as u32) << 8) | (a as u32)
}

#[inline]
pub const fn rgb_to_rgba(rgb: Rgb) -> u32 {
    pack_rgba(rgb.r, rgb.g, rgb.b, 0xFF)
}

#[inline]
pub const fn unpack_rgb(rgba: u32) -> Rgb {
    Rgb {
        r: ((rgba >> 24) & 0xFF) as u8,
        g: ((rgba >> 16) & 0xFF) as u8,
        b: ((rgba >> 8) & 0xFF) as u8,
    }
}

#[inline]
pub fn dim_rgba(rgba: u32) -> u32 {
    let r = (((rgba >> 24) & 0xFF) * 2 / 3) as u8;
    let g = (((rgba >> 16) & 0xFF) * 2 / 3) as u8;
    let b = (((rgba >> 8) & 0xFF) * 2 / 3) as u8;
    let a = (rgba & 0xFF) as u8;
    pack_rgba(r, g, b, a)
}

#[derive(Debug, Clone, Copy)]
pub struct TerminalPalette {
    pub background: Rgb,
    pub foreground: Rgb,
    pub cursor: Rgb,
    pub cursor_accent: Rgb,
    pub selection_rgba: u32,
    pub ansi: [Rgb; 16],
}

/// Exact Dark palette matching `apps/seller/web-src/terminal/utils.ts` `xtermTheme()`.
pub const DARK_PALETTE: TerminalPalette = TerminalPalette {
    background: Rgb { r: 0x14, g: 0x16, b: 0x18 },
    foreground: Rgb { r: 0xe7, g: 0xe9, b: 0xeb },
    cursor: Rgb { r: 0xef, g: 0xed, b: 0xe8 },
    cursor_accent: Rgb { r: 0x14, g: 0x16, b: 0x18 },
    selection_rgba: pack_rgba(137, 174, 222, 77), // rgba(137, 174, 222, 0.30)
    ansi: [
        Rgb { r: 0x24, g: 0x27, b: 0x2b }, // 0 black
        Rgb { r: 0xf0, g: 0x8b, b: 0x82 }, // 1 red
        Rgb { r: 0x7b, g: 0xca, b: 0x9c }, // 2 green
        Rgb { r: 0xe4, g: 0xbc, b: 0x72 }, // 3 yellow
        Rgb { r: 0x89, g: 0xad, b: 0xd2 }, // 4 blue
        Rgb { r: 0xcf, g: 0xa2, b: 0xe6 }, // 5 magenta
        Rgb { r: 0x7a, g: 0xc7, b: 0xd1 }, // 6 cyan
        Rgb { r: 0xd9, g: 0xd8, b: 0xd4 }, // 7 white
        Rgb { r: 0x76, g: 0x7b, b: 0x82 }, // 8 brightBlack
        Rgb { r: 0xf5, g: 0xa8, b: 0xa1 }, // 9 brightRed
        Rgb { r: 0x99, g: 0xd9, b: 0xb4 }, // 10 brightGreen
        Rgb { r: 0xed, g: 0xd0, b: 0x93 }, // 11 brightYellow
        Rgb { r: 0xa8, g: 0xc6, b: 0xe6 }, // 12 brightBlue
        Rgb { r: 0xdf, g: 0xbc, b: 0xef }, // 13 brightMagenta
        Rgb { r: 0x9a, g: 0xd8, b: 0xe0 }, // 14 brightCyan
        Rgb { r: 0xf5, g: 0xf4, b: 0xf1 }, // 15 brightWhite
    ],
};

/// Exact Light palette matching `apps/seller/web-src/terminal/utils.ts` `xtermTheme()`.
pub const LIGHT_PALETTE: TerminalPalette = TerminalPalette {
    background: Rgb { r: 0xf8, g: 0xf9, b: 0xfa },
    foreground: Rgb { r: 0x23, g: 0x27, b: 0x2c },
    cursor: Rgb { r: 0x29, g: 0x28, b: 0x25 },
    cursor_accent: Rgb { r: 0xf8, g: 0xf9, b: 0xfa },
    selection_rgba: pack_rgba(52, 93, 145, 51), // rgba(52, 93, 145, 0.20)
    ansi: [
        Rgb { r: 0x23, g: 0x27, b: 0x2c }, // 0 black
        Rgb { r: 0xae, g: 0x39, b: 0x33 }, // 1 red
        Rgb { r: 0x28, g: 0x69, b: 0x47 }, // 2 green
        Rgb { r: 0x86, g: 0x58, b: 0x0e }, // 3 yellow
        Rgb { r: 0x28, g: 0x5c, b: 0x99 }, // 4 blue
        Rgb { r: 0x7a, g: 0x45, b: 0x7e }, // 5 magenta
        Rgb { r: 0x21, g: 0x67, b: 0x73 }, // 6 cyan
        Rgb { r: 0xd6, g: 0xd4, b: 0xce }, // 7 white
        Rgb { r: 0x60, g: 0x67, b: 0x72 }, // 8 brightBlack
        Rgb { r: 0xc6, g: 0x4b, b: 0x44 }, // 9 brightRed
        Rgb { r: 0x33, g: 0x80, b: 0x58 }, // 10 brightGreen
        Rgb { r: 0x9f, g: 0x6b, b: 0x17 }, // 11 brightYellow
        Rgb { r: 0x39, g: 0x70, b: 0xb2 }, // 12 brightBlue
        Rgb { r: 0x93, g: 0x58, b: 0x98 }, // 13 brightMagenta
        Rgb { r: 0x2c, g: 0x80, b: 0x8e }, // 14 brightCyan
        Rgb { r: 0xff, g: 0xff, b: 0xff }, // 15 brightWhite
    ],
};

impl TerminalPalette {
    pub const fn for_theme(theme: ThemeKind) -> &'static Self {
        match theme {
            ThemeKind::Dark => &DARK_PALETTE,
            ThemeKind::Light => &LIGHT_PALETTE,
        }
    }

    pub fn indexed_rgb(&self, index: u8, overrides: &TermColors) -> Rgb {
        if let Some(rgb) = overrides[index as usize] {
            return rgb;
        }
        match index {
            0..=15 => self.ansi[index as usize],
            16..=231 => {
                let idx = index - 16;
                let r = idx / 36;
                let g = (idx % 36) / 6;
                let b = idx % 6;
                const LEVELS: [u8; 6] = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
                Rgb {
                    r: LEVELS[r as usize],
                    g: LEVELS[g as usize],
                    b: LEVELS[b as usize],
                }
            }
            232..=255 => {
                let gray = 8u8.saturating_add((index - 232).saturating_mul(10));
                Rgb {
                    r: gray,
                    g: gray,
                    b: gray,
                }
            }
        }
    }

    pub fn named_rgb(&self, named: NamedColor, overrides: &TermColors) -> Rgb {
        if let Some(rgb) = overrides[named] {
            return rgb;
        }
        match named {
            NamedColor::Black => self.ansi[0],
            NamedColor::Red => self.ansi[1],
            NamedColor::Green => self.ansi[2],
            NamedColor::Yellow => self.ansi[3],
            NamedColor::Blue => self.ansi[4],
            NamedColor::Magenta => self.ansi[5],
            NamedColor::Cyan => self.ansi[6],
            NamedColor::White => self.ansi[7],
            NamedColor::BrightBlack => self.ansi[8],
            NamedColor::BrightRed => self.ansi[9],
            NamedColor::BrightGreen => self.ansi[10],
            NamedColor::BrightYellow => self.ansi[11],
            NamedColor::BrightBlue => self.ansi[12],
            NamedColor::BrightMagenta => self.ansi[13],
            NamedColor::BrightCyan => self.ansi[14],
            NamedColor::BrightWhite => self.ansi[15],
            NamedColor::Foreground | NamedColor::BrightForeground => self.foreground,
            NamedColor::Background => self.background,
            NamedColor::Cursor => self.cursor,
            NamedColor::DimBlack => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[0]))),
            NamedColor::DimRed => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[1]))),
            NamedColor::DimGreen => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[2]))),
            NamedColor::DimYellow => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[3]))),
            NamedColor::DimBlue => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[4]))),
            NamedColor::DimMagenta => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[5]))),
            NamedColor::DimCyan => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[6]))),
            NamedColor::DimWhite => unpack_rgb(dim_rgba(rgb_to_rgba(self.ansi[7]))),
            NamedColor::DimForeground => unpack_rgb(dim_rgba(rgb_to_rgba(self.foreground))),
        }
    }

    pub fn resolve_color(&self, color: Color, overrides: &TermColors) -> Rgb {
        match color {
            Color::Spec(rgb) => rgb,
            Color::Indexed(idx) => self.indexed_rgb(idx, overrides),
            Color::Named(named) => self.named_rgb(named, overrides),
        }
    }

    /// Resolve a `TermColors` query index (used by `Event::ColorRequest`, e.g., OSC 10/11/12/4).
    pub fn resolve_color_index(&self, index: usize, overrides: &TermColors) -> Rgb {
        if let Some(rgb) = overrides[index] {
            return rgb;
        }
        match index {
            0..=255 => self.indexed_rgb(index as u8, overrides),
            256 => self.foreground,
            257 => self.background,
            258 => self.cursor,
            _ => self.foreground,
        }
    }
}
