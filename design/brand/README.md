# Brand images

The mark: a spotted-tailed quoll's head, mouth open in a snarl, in brush and
ink: soot black (#22211D) and quoll-fur rust (#A8462C) on warm paper (#F5F3EF).
The app's copies are in `apps/app/public/`: `mark-light.svg` (dark mode shows it on a paper tile),
`favicon.svg`, `favicon-32.png` and `apple-touch-icon.png`.

| File                        | Where it goes                                      |
| --------------------------- | -------------------------------------------------- |
| `avatar-500.png`            | The GitHub organization's or repository's picture  |
| `mark-1024.png`             | Anywhere that needs the mark on paper              |
| `mark-transparent-1024.png` | Anywhere that needs the mark on its own background |
| `mark-tile.svg`             | The mark on paper, as a vector                     |

## How the mark was made

The same way as Hod's mark:

1. GPT Image 2.6 Sunburst, through OpenRouter, drew 18 options. The prompt is
   in `source/prompt.txt`. `source/sheet-head.jpg` shows the six head-and-shoulders options;
   number 3 was chosen (`source/chosen.png`).
2. `source/trace.py` traced it to SVG with vtracer, ink and rust separately.
   Specks are filtered out, which also drops the whiskers. To trace again, run
   it from an empty folder, then copy `mark-light.svg` into
   `apps/app/public/`:

   ```
   uv run --with vtracer --with pillow python /path/to/source/trace.py /path/to/source/chosen.png
   ```

3. The favicon and the home-screen icon are a crop of just the head, because
   the whole mark doesn't read at 32 px.
