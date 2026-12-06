import { useEffect, useRef } from "react";

import styles from "./HomeScene.module.css";
import { useCoverPalette } from "./coverPalette";
import type { HomeAppearance, HomeBook } from "./types";

// Static raster texture, regenerated only when the material changes.
function MaterialTexture({ kind }: { kind: HomeAppearance["material"] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    let seed = 193;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const size = 640;
    canvas.width = size;
    canvas.height = size;
    const pixels = context.createImageData(size, size);
    for (let index = 0; index < pixels.data.length; index += 4) {
      const grain = Math.floor(80 + random() * 100);
      pixels.data[index] = grain;
      pixels.data[index + 1] = grain;
      pixels.data[index + 2] = grain;
      pixels.data[index + 3] = kind === "paper" ? 28 : 36;
    }
    context.putImageData(pixels, 0, 0);
    if (kind === "paper") {
      context.strokeStyle = "rgba(110,100,80,.12)";
      context.lineWidth = 0.4;
      for (let index = 0; index < 3400; index++) {
        const x = random() * size;
        const y = random() * size;
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(x + random() * 7, y + random() * 3);
        context.stroke();
      }
    }
  }, [kind]);
  return <canvas ref={ref} className={styles["material-grain"]} aria-hidden="true" />;
}

function BookAtmosphere({ book, active }: { book: HomeBook; active: boolean }) {
  const palette = useCoverPalette(book.coverUrl, book.palette);
  return (
    <div
      className={active ? `${styles.atmosphere} ${styles.active}` : styles.atmosphere}
      style={{
        background: `radial-gradient(ellipse at 77% 32%, ${palette.light} 0%, ${palette.color} 65%)`,
      }}
    >
      {book.coverUrl && (
        <div
          className={styles["cover-wash"]}
          style={{ backgroundImage: `url(${JSON.stringify(book.coverUrl)})` }}
        />
      )}
    </div>
  );
}

type HomeBackdropProps = {
  books: readonly HomeBook[];
  selectedId: string | null;
  appearance: HomeAppearance;
};

export function HomeBackdrop({ books, selectedId, appearance }: HomeBackdropProps) {
  const atmosphereClass = styles[`atmosphere-${appearance.atmosphere}`];
  return (
    <>
      <div className={styles["desk-ground"]} aria-hidden="true" />
      <MaterialTexture kind={appearance.material} />
      <div className={styles["window-light"]} aria-hidden="true" />
      <div
        className={
          atmosphereClass ? `${styles.atmospheres} ${atmosphereClass}` : styles.atmospheres
        }
        aria-hidden="true"
      >
        {books.map((book) => (
          <BookAtmosphere key={book.id} book={book} active={selectedId === book.id} />
        ))}
      </div>
      <div className={styles["scene-vignette"]} aria-hidden="true" />
    </>
  );
}
