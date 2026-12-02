"""
One-off migration: convert all Tailwind arbitrary `[Npx]` values in apps/web/src
to `[Nrem]` (with N divided by 16). Also handles a known inline-style site and
selected layout-meaningful px values in globals.css.

Hairlines (1px borders) and decorative shadow blur radii in CSS are left as px
on purpose — those are not layout dimensions.

Usage: python scripts/convert-px-to-rem.py
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB_SRC = ROOT / "apps" / "web" / "src"


def px_to_rem_str(px: float) -> str:
    """Return 'Nrem' with up to 4 fractional digits, trimmed of trailing zeros."""
    rem = px / 16
    s = f"{rem:.4f}".rstrip("0").rstrip(".")
    return f"{s}rem"


TAILWIND_ARBITRARY = re.compile(r"\[(\d+(?:\.\d+)?)px\]")


def convert_tailwind_arbitrary(text: str) -> tuple[str, int]:
    count = 0

    def repl(match: re.Match[str]) -> str:
        nonlocal count
        count += 1
        return f"[{px_to_rem_str(float(match.group(1)))}]"

    return TAILWIND_ARBITRARY.sub(repl, text), count


def sweep_tsx() -> int:
    total = 0
    files = sorted(
        list(WEB_SRC.rglob("*.tsx")) + list(WEB_SRC.rglob("*.ts"))
    )
    for path in files:
        original = path.read_text(encoding="utf-8")
        if "[" not in original or "px]" not in original:
            continue
        updated, n = convert_tailwind_arbitrary(original)
        if n == 0:
            continue
        path.write_text(updated, encoding="utf-8")
        print(f"  [tsx] {n:3d}  {path.relative_to(ROOT).as_posix()}")
        total += n
    return total


def fix_inline_style() -> int:
    """ScheduleCalendar.tsx uses `gridTemplateColumns: '40px repeat(7, 1fr)'`."""
    target = WEB_SRC / "components" / "schedules" / "ScheduleCalendar.tsx"
    if not target.exists():
        return 0
    text = target.read_text(encoding="utf-8")
    new_text = text.replace(
        "gridTemplateColumns: '40px repeat(7, 1fr)'",
        "gridTemplateColumns: '2.5rem repeat(7, 1fr)'",
    )
    if new_text == text:
        return 0
    target.write_text(new_text, encoding="utf-8")
    print(f"  [inline] 1  {target.relative_to(ROOT).as_posix()}")
    return 1


def fix_globals_css() -> int:
    """Convert layout-meaningful px values in globals.css to rem.

    Kept as px (intentionally):
      - box-shadow blur radii (`0 0 20px`) — decorative only
      - outline + outline-offset (`2px`) — hairline focus rings
      - scrollbar `border: 2px solid` — hairline visual separator
    Converted to rem:
      - `border-radius: 4px` → `0.25rem`
      - scrollbar `width: 10px` / `height: 10px` → `0.625rem`
      - scrollbar `border-radius: 5px` → `0.3125rem`
    """
    target = WEB_SRC / "styles" / "globals.css"
    if not target.exists():
        return 0
    text = target.read_text(encoding="utf-8")
    original = text

    # focus styles
    text = text.replace("border-radius: 4px;", "border-radius: 0.25rem;")
    # scrollbar size
    text = text.replace("width: 10px;", "width: 0.625rem;")
    text = text.replace("height: 10px;", "height: 0.625rem;")
    # scrollbar thumb radius
    text = text.replace("border-radius: 5px;", "border-radius: 0.3125rem;")

    if text == original:
        return 0
    target.write_text(text, encoding="utf-8")
    print(f"  [css] globals.css updated")
    return 1


def main() -> None:
    print("Converting Tailwind [Npx] -> [Nrem] across apps/web/src ...")
    n_tw = sweep_tsx()
    print(f"  -> {n_tw} arbitrary values converted")

    print("Fixing one inline-style px site ...")
    n_inline = fix_inline_style()

    print("Fixing layout-meaningful px in globals.css ...")
    n_css = fix_globals_css()

    print()
    print(f"Done. tailwind={n_tw}  inline={n_inline}  css={n_css}")


if __name__ == "__main__":
    main()
