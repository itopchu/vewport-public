"""
Convert direct Lucide icon `size={N}` props in apps/web/src JSX to className-based
sizing using `h-X w-X` Tailwind utilities, so icons scale with the user's root
font-size (browser zoom + a11y).

Skips:
- LoadingSpinner — its own wrapper already translates the numeric `size` prop
  to a class internally (see apps/web/src/components/shared/loading-spinner.tsx).
- Non-numeric sizes (e.g. `size={iconSize}` referencing a variable).

Approach
--------
Walk every JSX element start tag containing `size={N}` and either merge a
new "h-X w-X" pair into the existing className value, or insert a new
className attribute where the size attr used to be. Operates on the raw
text — the regex is anchored to JSX-shaped element openings to keep the
risk of false positives low.

Usage: python scripts/convert-icon-sizes-to-rem.py
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB_SRC = ROOT / "apps" / "web" / "src"


def size_class(px: int) -> str:
    """Mirror lib/icon-size.ts iconSizeClass()."""
    table = {
        10: "h-2.5 w-2.5",
        12: "h-3 w-3",
        14: "h-3.5 w-3.5",
        16: "h-4 w-4",
        20: "h-5 w-5",
        24: "h-6 w-6",
        28: "h-7 w-7",
        32: "h-8 w-8",
        36: "h-9 w-9",
        40: "h-10 w-10",
        44: "h-11 w-11",
        48: "h-12 w-12",
        56: "h-14 w-14",
    }
    if px in table:
        return table[px]
    rem = px / 16
    rounded = ("%.4f" % rem).rstrip("0").rstrip(".")
    return f"h-[{rounded}rem] w-[{rounded}rem]"


# Match an opening JSX element from `<Component` up to the closing `>` or `/>`.
# We allow nested braces inside attribute values via a tolerant character class.
ELEMENT_RE = re.compile(
    r"<([A-Z][A-Za-z0-9_]*)((?:[^<>{}]|\{[^{}]*\})*?)(/?)>",
    re.DOTALL,
)

SIZE_ATTR_RE = re.compile(r"\s+size=\{(\d+)\}")
CLASSNAME_STR_RE = re.compile(r'className="([^"]*)"')
CLASSNAME_CN_RE = re.compile(r"className=\{cn\(\s*'([^']*)'", re.DOTALL)


def transform_element(component: str, attrs: str, self_close: str) -> tuple[str, bool]:
    """Return (new_attrs, changed). Skip LoadingSpinner."""
    if component == "LoadingSpinner":
        return attrs, False

    m = SIZE_ATTR_RE.search(attrs)
    if not m:
        return attrs, False

    px = int(m.group(1))
    extra = size_class(px)

    # Try to merge into an existing string className first.
    cls_match = CLASSNAME_STR_RE.search(attrs)
    if cls_match:
        existing = cls_match.group(1).strip()
        merged = f'className="{extra} {existing}"' if existing else f'className="{extra}"'
        attrs_no_size = attrs[: m.start()] + attrs[m.end() :]
        new_attrs = (
            attrs_no_size[: cls_match.start() - (m.end() - m.start() if cls_match.start() > m.end() else 0)]
            if False
            else None
        )
        # Easier: do the two replacements in sequence on the original attrs.
        result = attrs[: m.start()] + attrs[m.end() :]
        cls_match2 = CLASSNAME_STR_RE.search(result)
        if cls_match2:
            result = result[: cls_match2.start()] + merged + result[cls_match2.end() :]
            return result, True
        return result, True  # safety: should not happen if first match found

    # Try to merge into a className={cn('...', ...)} call (only if the first arg is a string literal).
    cn_match = CLASSNAME_CN_RE.search(attrs)
    if cn_match:
        existing = cn_match.group(1).strip()
        merged_inner = f"'{extra} {existing}'" if existing else f"'{extra}'"
        result = attrs[: m.start()] + attrs[m.end() :]
        cn_match2 = CLASSNAME_CN_RE.search(result)
        if cn_match2:
            replacement = f"className={{cn(\n        {merged_inner}" if "\n" in cn_match2.group(0) else f"className={{cn({merged_inner}"
            # Simpler: replace only the first arg's literal value inside the cn(...) string we matched.
            # Find the literal in cn(...) and replace it.
            full_call = cn_match2.group(0)
            # Replace the first `'...'` literal with our merged_inner.
            new_full_call = re.sub(r"'[^']*'", merged_inner, full_call, count=1)
            result = result[: cn_match2.start()] + new_full_call + result[cn_match2.end() :]
            return result, True
        return result, True

    # No className present — replace `size={N}` with `className="h-X w-X"`.
    result = attrs[: m.start()] + f' className="{extra}"' + attrs[m.end() :]
    return result, True


def convert_file(path: Path) -> int:
    text = path.read_text(encoding="utf-8")
    if "size={" not in text:
        return 0

    counter = {"n": 0}

    def repl(match: re.Match[str]) -> str:
        component = match.group(1)
        attrs = match.group(2)
        self_close = match.group(3)
        new_attrs, changed = transform_element(component, attrs, self_close)
        if changed:
            counter["n"] += 1
            return f"<{component}{new_attrs}{self_close}>"
        return match.group(0)

    new_text = ELEMENT_RE.sub(repl, text)
    if counter["n"] == 0:
        return 0
    path.write_text(new_text, encoding="utf-8")
    return counter["n"]


def main() -> None:
    files = sorted(list(WEB_SRC.rglob("*.tsx")) + list(WEB_SRC.rglob("*.ts")))
    total = 0
    touched_files = 0
    for path in files:
        n = convert_file(path)
        if n:
            touched_files += 1
            total += n
            print(f"  {n:3d}  {path.relative_to(ROOT).as_posix()}")
    print()
    print(f"Done. Converted {total} icon size props across {touched_files} files.")


if __name__ == "__main__":
    main()
