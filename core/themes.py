"""Theme catalogue shared by the server-rendered Settings page and API."""

THEMES = [
    {
        "code": "midnight",
        "accent": "#a78bfa",
        "colors": ["#a78bfa", "#0b0812", "#17101f"],
        "name_key": "theme.midnight",
        "desc_key": "theme.midnight_desc",
    },
    {
        "code": "pure-black",
        "accent": "#c9c4e0",
        "colors": ["#c9c4e0", "#050506", "#101013"],
        "name_key": "theme.pure_black",
        "desc_key": "theme.pure_black_desc",
    },
    {
        "code": "dark-blue",
        "accent": "#5b8cff",
        "colors": ["#5b8cff", "#050c1c", "#0c1b38"],
        "name_key": "theme.dark_blue",
        "desc_key": "theme.dark_blue_desc",
    },
    {
        "code": "ocean",
        "accent": "#2dd4bf",
        "colors": ["#2dd4bf", "#03181c", "#0a2e34"],
        "name_key": "theme.ocean",
        "desc_key": "theme.ocean_desc",
    },
    {
        "code": "rose",
        "accent": "#f472b6",
        "colors": ["#f472b6", "#1c0914", "#301322"],
        "name_key": "theme.rose",
        "desc_key": "theme.rose_desc",
    },
    {
        "code": "lavender",
        "accent": "#7c5cd6",
        "colors": ["#7c5cd6", "#f3eefb", "#ffffff"],
        "name_key": "theme.lavender",
        "desc_key": "theme.lavender_desc",
    },
    {
        "code": "emerald",
        "accent": "#34d399",
        "colors": ["#34d399", "#05170e", "#0b2b1c"],
        "name_key": "theme.emerald",
        "desc_key": "theme.emerald_desc",
    },
    {
        "code": "sunset",
        "accent": "#fb923c",
        "colors": ["#fb923c", "#1e0d08", "#351810"],
        "name_key": "theme.sunset",
        "desc_key": "theme.sunset_desc",
    },
    {
        "code": "cherry",
        "accent": "#f43f5e",
        "colors": ["#f43f5e", "#180507", "#2c0c11"],
        "name_key": "theme.cherry",
        "desc_key": "theme.cherry_desc",
    },
    {
        "code": "light",
        "accent": "#5b5fe0",
        "colors": ["#5b5fe0", "#f4f4f8", "#ffffff"],
        "name_key": "theme.light",
        "desc_key": "theme.light_desc",
    },
]

THEME_CODES = [theme["code"] for theme in THEMES]
DEFAULT_THEME = "midnight"
ACCENT_PATTERN = r"^#[0-9a-fA-F]{6}$"
