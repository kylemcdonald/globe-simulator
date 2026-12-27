"""Make the display copies of the photographs for the filmstrip and the comparison.

Nothing in these images reaches the renderer.
"""

from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from PIL import Image


def copies(file):
    frame = int(file.stem.split("e")[-1])
    photo = Image.open(file)
    photo.draft("RGB", (1920, 1000))
    photo.thumbnail((1920, 1280), Image.Resampling.LANCZOS)
    photo.save(f"app/photos/{frame}.jpg", quality=89)
    photo.thumbnail((300, 200), Image.Resampling.LANCZOS)
    photo.save(f"app/thumbs/{frame}.jpg", quality=86)


if __name__ == "__main__":
    for d in ["app/photos", "app/thumbs"]:
        Path(d).mkdir(exist_ok=True, parents=True)
    with ProcessPoolExecutor(5) as pool:
        list(pool.map(copies, sorted(Path("references").glob("iss*.jpg"))))
