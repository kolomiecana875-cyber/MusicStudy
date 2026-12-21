"""Central registry of interface languages (ISO 639-1 plus a few common variants).

Each entry is ``(code, native_name, english_name, is_rtl)``. The list is used by
the Django views (server-side language autodetection, validation of saved
preferences) and is serialized into the page so the client-side i18n engine uses
the exact same registry.
"""

from __future__ import annotations

import re

# Ordered roughly by English name, with the most requested languages kept near
# the top so the Settings -> Language tab feels familiar without searching.
LANGUAGE_ENTRIES = [
    ("uk", "Українська", "Ukrainian", False),
    ("en", "English", "English", False),
    ("pl", "Polski", "Polish", False),
    ("de", "Deutsch", "German", False),
    ("fr", "Français", "French", False),
    ("es", "Español", "Spanish", False),
    ("it", "Italiano", "Italian", False),
    ("pt", "Português", "Portuguese", False),
    ("nl", "Nederlands", "Dutch", False),
    ("sv", "Svenska", "Swedish", False),
    ("no", "Norsk", "Norwegian", False),
    ("nb", "Norsk (bokmål)", "Norwegian Bokmål", False),
    ("nn", "Norsk (nynorsk)", "Norwegian Nynorsk", False),
    ("da", "Dansk", "Danish", False),
    ("fi", "Suomi", "Finnish", False),
    ("is", "Íslenska", "Icelandic", False),
    ("fo", "Føroyskt", "Faroese", False),
    ("cs", "Čeština", "Czech", False),
    ("sk", "Slovenčina", "Slovak", False),
    ("hu", "Magyar", "Hungarian", False),
    ("ro", "Română", "Romanian", False),
    ("mo", "Moldovenească", "Moldovan", False),
    ("bg", "Български", "Bulgarian", False),
    ("el", "Ελληνικά", "Greek", False),
    ("tr", "Türkçe", "Turkish", False),
    ("ru", "Русский", "Russian", False),
    ("be", "Беларуская", "Belarusian", False),
    ("sr", "Српски", "Serbian", False),
    ("hr", "Hrvatski", "Croatian", False),
    ("bs", "Bosanski", "Bosnian", False),
    ("mk", "Македонски", "Macedonian", False),
    ("sl", "Slovenščina", "Slovenian", False),
    ("sq", "Shqip", "Albanian", False),
    ("lt", "Lietuvių", "Lithuanian", False),
    ("lv", "Latviešu", "Latvian", False),
    ("et", "Eesti", "Estonian", False),
    ("ga", "Gaeilge", "Irish", False),
    ("gd", "Gàidhlig", "Scottish Gaelic", False),
    ("cy", "Cymraeg", "Welsh", False),
    ("br", "Brezhoneg", "Breton", False),
    ("eu", "Euskara", "Basque", False),
    ("ca", "Català", "Catalan", False),
    ("gl", "Galego", "Galician", False),
    ("ast", "Asturianu", "Asturian", False),
    ("oc", "Occitan", "Occitan", False),
    ("co", "Corsu", "Corsican", False),
    ("sc", "Sardu", "Sardinian", False),
    ("rm", "Rumantsch", "Romansh", False),
    ("lb", "Lëtzebuergesch", "Luxembourgish", False),
    ("fy", "Frysk", "Frisian", False),
    ("li", "Limburgs", "Limburgish", False),
    ("gv", "Gaelg", "Manx", False),
    ("kw", "Kernewek", "Cornish", False),
    ("hsb", "Hornjoserbsce", "Upper Sorbian", False),
    ("dsb", "Dolnoserbski", "Lower Sorbian", False),
    ("se", "Davvisámegiella", "Northern Sami", False),
    ("kl", "Kalaallisut", "Greenlandic", False),
    ("la", "Latina", "Latin", False),
    ("eo", "Esperanto", "Esperanto", False),
    ("ia", "Interlingua", "Interlingua", False),
    ("ie", "Interlingue", "Interlingue", False),
    ("vo", "Volapük", "Volapük", False),
    ("ar", "العربية", "Arabic", True),
    ("he", "עברית", "Hebrew", True),
    ("fa", "فارسی", "Persian", True),
    ("ur", "اردو", "Urdu", True),
    ("ps", "پښتو", "Pashto", True),
    ("sd", "سنڌي", "Sindhi", True),
    ("ug", "ئۇيغۇرچە", "Uyghur", True),
    ("yi", "ייִדיש", "Yiddish", True),
    ("dv", "ދިވެހި", "Dhivehi", True),
    ("ks", "کٲشُر", "Kashmiri", True),
    ("ckb", "کوردی", "Central Kurdish (Sorani)", True),
    ("ku", "Kurdî", "Kurdish", False),
    ("hi", "हिन्दी", "Hindi", False),
    ("bn", "বাংলা", "Bengali", False),
    ("pa", "ਪੰਜਾਬੀ", "Punjabi", False),
    ("gu", "ગુજરાતી", "Gujarati", False),
    ("or", "ଓଡ଼ିଆ", "Odia", False),
    ("ta", "தமிழ்", "Tamil", False),
    ("te", "తెలుగు", "Telugu", False),
    ("kn", "ಕನ್ನಡ", "Kannada", False),
    ("ml", "മലയാളം", "Malayalam", False),
    ("si", "සිංහල", "Sinhala", False),
    ("ne", "नेपाली", "Nepali", False),
    ("sa", "संस्कृतम्", "Sanskrit", False),
    ("as", "অসমীয়া", "Assamese", False),
    ("bh", "भोजपुरी", "Bihari", False),
    ("mai", "मैथिली", "Maithili", False),
    ("zh", "中文 (简体)", "Chinese (Simplified)", False),
    ("zh-hant", "中文 (繁體)", "Chinese (Traditional)", False),
    ("ja", "日本語", "Japanese", False),
    ("ko", "한국어", "Korean", False),
    ("th", "ไทย", "Thai", False),
    ("lo", "ລາວ", "Lao", False),
    ("km", "ខ្មែរ", "Khmer", False),
    ("my", "မြန်မာ", "Burmese", False),
    ("vi", "Tiếng Việt", "Vietnamese", False),
    ("id", "Bahasa Indonesia", "Indonesian", False),
    ("ms", "Bahasa Melayu", "Malay", False),
    ("fil", "Filipino", "Filipino", False),
    ("tl", "Tagalog", "Tagalog", False),
    ("jv", "Basa Jawa", "Javanese", False),
    ("su", "Basa Sunda", "Sundanese", False),
    ("mg", "Malagasy", "Malagasy", False),
    ("mi", "Te Reo Māori", "Maori", False),
    ("sm", "Gagana Samoa", "Samoan", False),
    ("to", "Lea faka-Tonga", "Tongan", False),
    ("fj", "Vosa Vakaviti", "Fijian", False),
    ("ty", "Reo Tahiti", "Tahitian", False),
    ("sw", "Kiswahili", "Swahili", False),
    ("am", "አማርኛ", "Amharic", False),
    ("ti", "ትግርኛ", "Tigrinya", False),
    ("om", "Afaan Oromoo", "Oromo", False),
    ("so", "Soomaali", "Somali", False),
    ("ha", "Hausa", "Hausa", False),
    ("ig", "Asụsụ Igbo", "Igbo", False),
    ("yo", "Yorùbá", "Yoruba", False),
    ("zu", "isiZulu", "Zulu", False),
    ("xh", "isiXhosa", "Xhosa", False),
    ("af", "Afrikaans", "Afrikaans", False),
    ("st", "Sesotho", "Southern Sotho", False),
    ("tn", "Setswana", "Tswana", False),
    ("ts", "Xitsonga", "Tsonga", False),
    ("ss", "siSwati", "Swati", False),
    ("ve", "Tshivenda", "Venda", False),
    ("nr", "isiNdebele", "Southern Ndebele", False),
    ("sn", "chiShona", "Shona", False),
    ("rw", "Ikinyarwanda", "Kinyarwanda", False),
    ("rn", "Kirundi", "Rundi", False),
    ("ln", "Lingála", "Lingala", False),
    ("kg", "Kikongo", "Kongo", False),
    ("lu", "Kiluba", "Luba-Katanga", False),
    ("lg", "Luganda", "Ganda", False),
    ("wo", "Wolof", "Wolof", False),
    ("ff", "Fulfulde", "Fula", False),
    ("bm", "Bamanankan", "Bambara", False),
    ("ee", "Eʋegbe", "Ewe", False),
    ("tw", "Twi", "Twi", False),
    ("ak", "Akan", "Akan", False),
    ("sg", "Sängö", "Sango", False),
    ("ny", "Chichewa", "Chichewa", False),
    ("mt", "Malti", "Maltese", False),
    ("az", "Azərbaycan dili", "Azerbaijani", False),
    ("kk", "Қазақша", "Kazakh", False),
    ("ky", "Кыргызча", "Kyrgyz", False),
    ("uz", "Oʻzbekcha", "Uzbek", False),
    ("tk", "Türkmençe", "Turkmen", False),
    ("tg", "Тоҷикӣ", "Tajik", False),
    ("tt", "Татарча", "Tatar", False),
    ("os", "Ирон", "Ossetic", False),
    ("mn", "Монгол хэл", "Mongolian", False),
    ("ka", "ქართული", "Georgian", False),
    ("hy", "Հայերեն", "Armenian", False),
    ("bo", "བོད་སྐད་", "Tibetan", False),
    ("dz", "རྫོང་ཁ", "Dzongkha", False),
    ("ii", "ꆈꌠꉙ", "Sichuan Yi", False),
    ("za", "Vahcuengh", "Zhuang", False),
    ("qu", "Runasimi", "Quechua", False),
    ("gn", "Avañe'ẽ", "Guarani", False),
    ("ay", "Aymar aru", "Aymara", False),
    ("ht", "Kreyòl ayisyen", "Haitian Creole", False),
    ("kab", "Taqbaylit", "Kabyle", False),
    ("udm", "Удмурт", "Udmurt", False),
]


def _build():
    seen = set()
    languages = []
    for code, native, english, rtl in LANGUAGE_ENTRIES:
        code = code.lower()
        if code in seen:
            continue
        seen.add(code)
        languages.append({
            "code": code,
            "native": native,
            "english": english,
            "dir": "rtl" if rtl else "ltr",
        })
    return languages


LANGUAGES = _build()
LANGUAGE_MAP = {item["code"]: item for item in LANGUAGES}
LANGUAGE_CODES = set(LANGUAGE_MAP)
RTL_LANGUAGES = {item["code"] for item in LANGUAGES if item["dir"] == "rtl"}
DEFAULT_LANGUAGE = "en"

# Common browser aliases and regional codes that map to our base entries.
LANGUAGE_ALIASES = {
    "iw": "he",
    "in": "id",
    "ji": "yi",
    "jw": "jv",
    "sh": "sr",
    "zh-cn": "zh",
    "zh-sg": "zh",
    "zh-hans": "zh",
    "zh-tw": "zh-hant",
    "zh-hk": "zh-hant",
    "zh-mo": "zh-hant",
    "zh-hant-tw": "zh-hant",
    "pt-br": "pt",
    "pt-pt": "pt",
    "en-us": "en",
    "en-gb": "en",
    "fil-ph": "fil",
    "nb-no": "nb",
    "nn-no": "nn",
    "no-no": "no",
    "sr-latn": "sr",
    "sr-cyrl": "sr",
    "az-latn": "az",
    "uz-latn": "uz",
    "ku-arab": "ckb",
}


def normalize_language(code) -> str | None:
    """Return a known language code for *code* (regional/alias tolerant)."""
    if not isinstance(code, str):
        return None
    value = code.strip().lower().replace("_", "-")
    if not value:
        return None
    if value in LANGUAGE_MAP:
        return value
    if value in LANGUAGE_ALIASES:
        return LANGUAGE_ALIASES[value]
    if "-" in value:
        base = value.split("-", 1)[0]
        if base in LANGUAGE_MAP:
            return base
        if base == "zh":
            return "zh"
    return None


def language_info(code):
    normalized = normalize_language(code)
    if not normalized:
        return None
    return LANGUAGE_MAP.get(normalized)


def is_rtl(code) -> bool:
    normalized = normalize_language(code)
    return bool(normalized and normalized in RTL_LANGUAGES)


def parse_accept_language(header: str) -> list[str]:
    """Parse an Accept-Language header into language tags ordered by weight."""
    if not header:
        return []
    entries = []
    for index, chunk in enumerate(header.split(",")):
        parts = chunk.strip().split(";")
        tag = parts[0].strip()
        if not tag or tag == "*":
            continue
        quality = 1.0
        for param in parts[1:]:
            param = param.strip()
            if param.startswith("q="):
                try:
                    quality = float(param[2:])
                except ValueError:
                    quality = 0.0
        entries.append((-quality, index, tag))
    entries.sort()
    return [tag for _, _, tag in entries]


def detect_language_from_header(header: str, fallback: str = DEFAULT_LANGUAGE) -> str:
    for tag in parse_accept_language(header):
        normalized = normalize_language(tag)
        if normalized:
            return normalized
    return fallback
