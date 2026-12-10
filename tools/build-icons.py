#!/usr/bin/env python3
"""Gera o sprite SVG de ícones embutido no index.html.

Procura todas as referências "#i-<nome>" em index.html e assets/js/*.js e
copia o desenho correspondente do pacote Font Awesome Free (CC BY 4.0).

Uso:
    python3 tools/build-icons.py [caminho/para/fontawesome-free/svgs]

O caminho padrão é node_modules/@fortawesome/fontawesome-free/svgs
(instale com: npm i -D @fortawesome/fontawesome-free).
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SVGS = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else
                    ROOT / "node_modules/@fortawesome/fontawesome-free/svgs")
INDEX = ROOT / "index.html"

sources = [INDEX.read_text(encoding="utf-8")]
sources += [p.read_text(encoding="utf-8") for p in (ROOT / "assets/js").glob("*.js")]
names = sorted(set(re.findall(r"#i-([a-z0-9-]+)", "\n".join(sources))))

symbols = []
for name in names:
    match = None
    for style in ("solid", "regular", "brands"):
        f = SVGS / style / f"{name}.svg"
        if f.exists():
            match = f
            break
    if not match:
        sys.exit(f"Ícone não encontrado: {name}")
    svg = match.read_text(encoding="utf-8")
    view_box = re.search(r'viewBox="([^"]+)"', svg).group(1)
    paths = "".join(re.findall(r"<path[^>]*/>", svg)).replace(' fill="currentColor"', "")
    symbols.append(f'<symbol id="i-{name}" viewBox="{view_box}">{paths}</symbol>')

sprite = ('<svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true">'
          "<!-- Font Awesome Free (https://fontawesome.com) - Ícones: CC BY 4.0 -->"
          + "".join(symbols) + "</svg>")

html = INDEX.read_text(encoding="utf-8")
html = re.sub(r"<!--ICONS:START-->.*?<!--ICONS:END-->",
              lambda _: f"<!--ICONS:START-->\n{sprite}\n<!--ICONS:END-->", html, flags=re.S)
INDEX.write_text(html, encoding="utf-8")
print(f"{len(symbols)} ícones gravados em index.html")
